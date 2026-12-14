// Skill market: GitHub repositories that hold skill folders (a folder with SKILL.md). The listing comes from the repo's
// file tree, and installing downloads only the files of the chosen folder. Everything fetched is untrusted.
import type { SkillListing } from "@bambao/protocol";
import { parseFrontmatter } from "./loader.ts";
import { safeEntryPath } from "./zip.ts";
import type { SourceFile } from "./install.ts";

/** Public repositories of skill folders. Replaced as a whole by pluginSettings.skills.sources when that is set. */
export const DEFAULT_SOURCES = [
	"anthropics/skills",
	"openai/skills",
	"obra/superpowers",
	"vercel-labs/agent-skills",
	"huggingface/skills",
	"getsentry/skills",
	"cloudflare/skills",
	"supabase/agent-skills",
	"trailofbits/skills",
	"coreyhaines31/marketingskills",
	"mattpocock/skills",
	"microsoft/skills",
	"K-Dense-AI/claude-scientific-skills",
	"jeffallan/claude-skills",
	"wshobson/agents",
	// Repositories that lead the skills.sh directory (the directory itself is searchable from the market page).
	"vercel-labs/skills",
	"vercel-labs/agent-browser",
	"heygen-com/hyperframes",
	"remotion-dev/skills",
];
const REPO = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})(?:@([A-Za-z0-9._\/-]{1,100}))?$/;
const FETCH_TIMEOUT_MS = 20_000;
const CACHE_MS = 10 * 60_000;
const MAX_SKILLS_PER_SOURCE = 300;
const MAX_FILES = 300;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 30 * 1024 * 1024;
const HEAD_BYTES = 8 * 1024;

export interface MarketSource {
	owner: string;
	repo: string;
	ref: string;
	/** The text the user wrote, `owner/repo[@ref]`. */
	id: string;
}

export function parseSources(value: unknown): MarketSource[] {
	const list = Array.isArray(value) && value.length ? value : DEFAULT_SOURCES;
	const out: MarketSource[] = [];
	for (const v of list) {
		const m = typeof v === "string" ? REPO.exec(v.trim()) : null;
		if (!m) throw new Error(`pluginSettings.skills.sources 中的 ${JSON.stringify(v)} 不是 owner/repo[@分支] 格式`);
		out.push({ owner: m[1]!, repo: m[2]!, ref: m[3] ?? "HEAD", id: `${m[1]}/${m[2]}${m[3] ? `@${m[3]}` : ""}` });
	}
	return out;
}

type Origin = "github" | "jsdelivr";

/** File content comes from the same service the file list came from, so a lagging CDN snapshot never points at missing files. */
const contentUrl = (s: MarketSource, path: string, origin: Origin) => {
	const encoded = path.split("/").map(encodeURIComponent).join("/");
	return origin === "github" ? `https://raw.githubusercontent.com/${s.owner}/${s.repo}/${s.ref}/${encoded}` : `https://cdn.jsdelivr.net/gh/${s.owner}/${s.repo}@${encodeURIComponent(s.ref)}/${encoded}`;
};

async function getJson(url: string): Promise<unknown> {
	// A token is optional; it only lifts GitHub's anonymous limit of 60 API calls an hour.
	const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
	const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: "application/vnd.github+json", "user-agent": "bambao", ...(token ? { authorization: `Bearer ${token}` } : {}) } });
	if (res.status === 403 || res.status === 429) throw new Error("GitHub 请求次数已达上限，请稍后再试（设置环境变量 GITHUB_TOKEN 可提高上限）");
	if (res.status === 404) throw new Error("找不到该仓库或分支");
	if (!res.ok) throw new Error(`GitHub 返回 ${res.status}`);
	return res.json();
}

async function getBytes(url: string, limit: number): Promise<Buffer> {
	const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { "user-agent": "bambao" } });
	if (!res.ok) throw new Error(`下载失败（${res.status}）：${url}`);
	const data = Buffer.from(await res.arrayBuffer());
	if (data.length > limit) throw new Error(`文件过大：${url}`);
	return data;
}

interface TreeEntry {
	path: string;
	type: string;
	size?: number;
}

/** jsDelivr's file listing: a CDN with no per-hour quota, so it goes first. It can lag a repo's latest push by a while. */
async function readTreeJsdelivr(s: MarketSource): Promise<TreeEntry[]> {
	const res = await fetch(`https://data.jsdelivr.com/v1/packages/gh/${s.owner}/${s.repo}@${encodeURIComponent(s.ref)}?structure=flat`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { "user-agent": "bambao" } });
	if (!res.ok) throw new Error(`jsDelivr 返回 ${res.status}`);
	const json = (await res.json()) as { files?: unknown };
	if (!Array.isArray(json.files)) throw new Error("jsDelivr 返回了无法识别的内容");
	const out: TreeEntry[] = [];
	for (const f of json.files as { name?: unknown; size?: unknown }[]) {
		if (typeof f?.name === "string" && f.name.startsWith("/")) out.push({ path: f.name.slice(1), type: "blob", size: typeof f.size === "number" ? f.size : undefined });
	}
	return out;
}

async function readTreeGithub(s: MarketSource): Promise<TreeEntry[]> {
	const json = (await getJson(`https://api.github.com/repos/${s.owner}/${s.repo}/git/trees/${encodeURIComponent(s.ref)}?recursive=1`)) as { tree?: unknown };
	if (!Array.isArray(json.tree)) return [];
	return json.tree.filter((e): e is TreeEntry => !!e && typeof (e as TreeEntry).path === "string" && (e as TreeEntry).type === "blob");
}

const hasSkill = (tree: readonly TreeEntry[]) => tree.some((e) => e.path === "SKILL.md" || e.path.endsWith("/SKILL.md"));

/**
 * Normally jsDelivr first (no quota). A manual refresh asks GitHub first for the latest state. Either way the other one
 * is the fallback: jsDelivr refuses very large repositories, and GitHub's anonymous quota runs out quickly.
 */
async function readTree(s: MarketSource, fresh: boolean): Promise<{ tree: TreeEntry[]; origin: Origin }> {
	const attempts: [Origin, () => Promise<TreeEntry[]>][] = [
		["jsdelivr", () => readTreeJsdelivr(s)],
		["github", () => readTreeGithub(s)],
	];
	if (fresh) attempts.reverse();
	let last: unknown;
	for (const [origin, read] of attempts) {
		try {
			const tree = await read();
			if (hasSkill(tree)) return { tree, origin };
		} catch (err) {
			last = err;
		}
	}
	throw last instanceof Error ? last : new Error("找不到技能");
}

/** Skill folders in a tree: folders holding a SKILL.md that sit under no other skill folder. */
export function skillFolders(tree: readonly TreeEntry[]): string[] {
	const roots = tree.filter((e) => e.path === "SKILL.md" || e.path.endsWith("/SKILL.md")).map((e) => e.path.slice(0, -"SKILL.md".length).replace(/\/$/, ""));
	return roots.filter((r) => !roots.some((o) => o !== r && (o === "" || r.startsWith(`${o}/`)))).filter((r) => r !== "").sort();
}

const cache = new Map<string, { at: number; items: SkillListing[] }>();
const treeCache = new Map<string, { at: number; tree: TreeEntry[]; origin: Origin }>();

async function cachedTree(s: MarketSource, fresh: boolean): Promise<{ tree: TreeEntry[]; origin: Origin }> {
	const hit = treeCache.get(s.id);
	if (hit && !fresh && Date.now() - hit.at < CACHE_MS) return hit;
	const read = await readTree(s, fresh);
	treeCache.set(s.id, { at: Date.now(), ...read });
	return read;
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const out = new Array<R>(items.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			while (next < items.length) {
				const i = next++;
				out[i] = await fn(items[i]!);
			}
		}),
	);
	return out;
}

async function describeFolders(s: MarketSource, folders: readonly string[], origin: Origin): Promise<SkillListing[]> {
	const items = await mapLimit(folders, 16, async (folder): Promise<SkillListing | undefined> => {
		try {
			const head = (await getBytes(contentUrl(s, `${folder}/SKILL.md`, origin), MAX_FILE_BYTES)).subarray(0, HEAD_BYTES).toString("utf8");
			const fm = parseFrontmatter(head);
			const description = fm.description?.trim();
			if (!description) return undefined;
			const base = folder.split("/").pop() ?? folder;
			return { source: s.id, path: folder, name: fm.name?.trim() || base, description: description.slice(0, 600), url: `https://github.com/${s.owner}/${s.repo}/tree/${s.ref}/${folder}` };
		} catch {
			return undefined;
		}
	});
	return items.filter((i): i is SkillListing => !!i);
}

export async function listSource(s: MarketSource, fresh: boolean): Promise<SkillListing[]> {
	const hit = cache.get(s.id);
	if (hit && !fresh && Date.now() - hit.at < CACHE_MS) return hit.items;
	const first = await cachedTree(s, fresh);
	let folders = skillFolders(first.tree).slice(0, MAX_SKILLS_PER_SOURCE);
	let list = await describeFolders(s, folders, first.origin);
	// A CDN snapshot can name files its own content endpoint no longer has; when most are missing, ask GitHub instead.
	if (first.origin === "jsdelivr" && list.length * 2 < folders.length) {
		try {
			const tree = await readTreeGithub(s);
			if (hasSkill(tree)) {
				treeCache.set(s.id, { at: Date.now(), tree, origin: "github" });
				folders = skillFolders(tree).slice(0, MAX_SKILLS_PER_SOURCE);
				list = await describeFolders(s, folders, "github");
			}
		} catch {
			// Keep what the CDN gave us.
		}
	}
	cache.set(s.id, { at: Date.now(), items: list });
	return list;
}

/** Downloads every file of one skill folder. `source` must be one of the configured sources. */
export async function downloadSkill(s: MarketSource, folder: string, fresh = false): Promise<SourceFile[]> {
	try {
		return await downloadOnce(s, folder, fresh);
	} catch (err) {
		// A cached file list can be older than the repository (a file was renamed or removed): read the list again once.
		if (fresh) throw err;
		return downloadOnce(s, folder, true);
	}
}

async function downloadOnce(s: MarketSource, folder: string, fresh: boolean): Promise<SourceFile[]> {
	const safe = safeEntryPath(`${folder}/x`);
	if (!safe || safe !== `${folder}/x`) throw new Error("技能路径不合法");
	const prefix = `${folder}/`;
	const cached = await cachedTree(s, fresh);
	const tree = cached.tree.filter((e) => e.path.startsWith(prefix));
	if (!tree.some((e) => e.path === `${prefix}SKILL.md`)) throw new Error("市场里找不到该技能，请刷新后重试");
	if (tree.length > MAX_FILES) throw new Error(`技能文件过多（上限 ${MAX_FILES} 个）`);
	const total = tree.reduce((n, e) => n + (e.size ?? 0), 0);
	if (total > MAX_TOTAL_BYTES) throw new Error("技能体积过大（上限 30MB）");
	const files = await mapLimit(tree, 6, async (e) => ({ path: e.path.slice(prefix.length), data: await getBytes(contentUrl(s, e.path, cached.origin), MAX_FILE_BYTES) }));
	// Hand back as if the folder were the archive root, so the installer names it from its frontmatter.
	return files.map((f) => ({ path: `${folder.split("/").pop()}/${f.path}`, data: f.data }));
}
