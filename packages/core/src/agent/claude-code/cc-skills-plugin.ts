// Bambao's skills as a local Claude Code plugin (docs/runtime-parity-impl-plan.md 2.A): a generated folder with a
// manifest and one link per skill folder, passed through the SDK `plugins` option. Skills show as `bambao:<name>`.
import { createHash } from "node:crypto";
import { cp, lstat, mkdir, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

export const CC_SKILLS_PLUGIN_NAME = "bambao";
const MANIFEST = { name: CC_SKILLS_PLUGIN_NAME, version: "1.0.0", description: "Skills managed by Bambao" };

/** One link inside the plugin's `skills/` folder. */
export interface SkillLink {
	name: string;
	target: string;
}

/** Folder name of a skill directory (trailing separators ignored). */
function skillName(dir: string): string {
	return basename(dir.replace(/[\\/]+$/, ""));
}

/** The links for a set of skill folders: valid names only, first folder of each name wins, sorted for a stable key. */
export function skillLinks(skillDirs: readonly string[]): SkillLink[] {
	const seen = new Set<string>();
	const links: SkillLink[] = [];
	for (const target of skillDirs) {
		const name = skillName(target);
		if (!name || name === "." || name === ".." || seen.has(name)) continue;
		seen.add(name);
		links.push({ name, target });
	}
	return links.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Where the plugin for these links lives. Each distinct set gets its own folder, so chats with different skills never
 * rewrite each other's links and a folder is never deleted (deleting through a junction risks the skill itself).
 */
export function skillsPluginDir(dataDir: string, links: readonly SkillLink[]): string {
	const key = createHash("sha256").update(JSON.stringify(links)).digest("hex").slice(0, 16);
	return join(dataDir, "runtimes", "claude-code", "skills-plugin", key);
}

async function exists(path: string): Promise<boolean> {
	try {
		await lstat(path);
		return true;
	} catch {
		return false;
	}
}

/** A directory junction on Windows (no admin rights needed), a directory symlink elsewhere; a copy if linking fails. */
async function linkSkill(link: SkillLink, skillsDir: string): Promise<void> {
	const at = join(skillsDir, link.name);
	if (await exists(at)) return;
	try {
		await symlink(link.target, at, process.platform === "win32" ? "junction" : "dir");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "EEXIST") return;
		await cp(link.target, at, { recursive: true });
	}
}

async function build(dir: string, links: readonly SkillLink[]): Promise<string> {
	const skillsDir = join(dir, "skills");
	await mkdir(join(dir, ".claude-plugin"), { recursive: true });
	await mkdir(skillsDir, { recursive: true });
	await writeFile(join(dir, ".claude-plugin", "plugin.json"), `${JSON.stringify(MANIFEST, null, 2)}\n`);
	for (const link of links) await linkSkill(link, skillsDir);
	return dir;
}

/** Builds in progress, per folder: two chats starting together share one build. */
const builds = new Map<string, Promise<string>>();

/**
 * The plugin folder holding these skills, (re)built on every call so a removed link comes back; `undefined` when there
 * are no skills. Existing links are kept as they are.
 */
export async function ensureSkillsPlugin(dataDir: string, skillDirs: readonly string[]): Promise<string | undefined> {
	const links = skillLinks(skillDirs);
	if (!links.length) return undefined;
	const dir = skillsPluginDir(dataDir, links);
	const running = builds.get(dir);
	if (running) return running;
	const pending = build(dir, links).finally(() => builds.delete(dir));
	builds.set(dir, pending);
	return pending;
}
