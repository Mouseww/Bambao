import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { createJsonStore, definePlugin } from "@bambao/plugin-sdk";
import type { SkillDocument, SkillExternal, SkillImportResult, SkillInfo, SkillMarketPage, SkillPublicHit, SkillRepo, SkillTrashItem, SkillUpdatePreview } from "@bambao/protocol";
import { paritySupport } from "@bambao/protocol";
import { loadSkillsFromDir, type Skill } from "./loader.ts";
import { checkSkillDocument, renderSkill, requireSkillName } from "./skill-file.ts";
import { BUILTIN_SKILLS, installBuiltinSkills } from "./builtin-skills.ts";
import { installSkillFiles } from "./install.ts";
import { downloadSkill, listSource, parseSources, type MarketSource } from "./market.ts";
import { applyUpdate, backupSkill, hashDir, hashFiles, isModified, listBackups, listTrash, moveToTrash, planUpdate, purgeTrash, readFolder, restoreBackup, restoreFromTrash, stripRoot, TRASH_DAYS, type MetaMap, type SkillMeta } from "./lifecycle.ts";
import { listExternal, resolveExternal } from "./external.ts";
import { searchSkillsSh } from "./skillssh.ts";
import { skillTokens } from "./tokens.ts";
import { readZip } from "./zip.ts";

const MAX_ZIP_BYTES = 20 * 1024 * 1024;

interface State {
	disabled: string[];
	/** Repositories the user subscribed to, `owner/repo[@ref]`. */
	repos?: string[];
}

interface MetaFile {
	items: MetaMap;
}

/** One card the personal home page shows: what this capability is and how to ask for it. */
export interface SkillCard {
	name: string;
	title: string;
	tagline: string;
	category: "office" | "creative" | "utility";
	examples: string[];
}

export default definePlugin({
	name: "skills",
	version: "0.1.0",
	async setup(ctx) {
		const library = join(ctx.dataDir, "library");
		await mkdir(library, { recursive: true });
		// Shipped skills live apart from the user's library and are rewritten on every start.
		const builtinDir = join(ctx.dataDir, "builtin");
		await installBuiltinSkills(builtinDir).catch((err: unknown) => ctx.log.warn(`内置技能写入失败：${err instanceof Error ? err.message : err}`));
		const builtinNames = new Set(BUILTIN_SKILLS.map((s) => s.name));
		const builtinMeta = new Map(BUILTIN_SKILLS.map((s) => [s.name, s]));
		const state = createJsonStore<State>(join(ctx.dataDir, "state.json"), () => ({ disabled: [] }));
		const trashDir = join(ctx.dataDir, "trash");
		const backups = join(ctx.dataDir, "backups");
		const metaStore = createJsonStore<MetaFile>(join(ctx.dataDir, "meta.json"), () => ({ items: {} }));
		const readMeta = async (): Promise<MetaMap> => (await metaStore.read()).items;
		const setMeta = (name: string, meta: SkillMeta | undefined) =>
			metaStore.update((m) => {
				const items = { ...m.items };
				if (meta) items[name] = meta;
				else delete items[name];
				return { items };
			});
		await purgeTrash(trashDir, undefined, TRASH_DAYS).catch(() => 0);

		/** Shipped repositories (or the settings override) plus the ones the user subscribed to. */
		const allSources = async (): Promise<MarketSource[]> => {
			const base = parseSources(ctx.settings.sources);
			const extra = parseSources((await state.read()).repos ?? []);
			const seen = new Set(base.map((x) => x.id));
			return [...base, ...extra.filter((x) => !seen.has(x.id))];
		};
		const sourceOf = (repo: string, ref: string): MarketSource => {
			const [src] = parseSources([ref && ref !== "HEAD" ? `${repo}@${ref}` : repo]);
			if (!src) throw new Error("仓库格式应为 owner/repo[@分支]");
			return src;
		};

		const ownSkills = (): Skill[] => loadSkillsFromDir({ dir: library }).skills.filter((s) => !builtinNames.has(s.name));
		const shippedSkills = (): Skill[] => loadSkillsFromDir({ dir: builtinDir }).skills.filter((s) => builtinNames.has(s.name));
		const skillDir = (name: string) => join(library, requireSkillName(name));
		/** Records where an installed skill came from and the files as installed, the baseline for edit and update checks. */
		const recordOrigin = async (name: string, src: MarketSource, path: string) => {
			await setMeta(name, { origin: { repo: `${src.owner}/${src.repo}`, ref: src.ref, path, installedAt: Date.now() }, hashes: hashDir(skillDir(name)) });
		};

		/** Folders of the enabled shipped and library skills: what PI discovers and what other runtimes link natively. */
		const enabledSkillDirs = async (): Promise<string[]> => {
			const disabled = new Set((await state.read()).disabled);
			return [...shippedSkills(), ...ownSkills()].filter((s) => !disabled.has(s.name)).map((s) => s.baseDir);
		};

		// Enabled library skills join PI's own discovery (~/.pi/agent/skills, <project>/.pi/skills).
		ctx.extension((pi) => {
			pi.on("resources_discover", async () => ({ skillPaths: await enabledSkillDirs() }));
		});

		// The same list as launch policy, for runtimes that load skills from folders of their own. Changes reach live chats
		// through ctx.reloadSessions(), which recomputes the policy.
		ctx.policy.contribute(async () => ({ skillDirs: await enabledSkillDirs() }));

		// PI loads skills itself (above), and runtimes with native skill folders load them from the launch policy. The rest
		// (ACP) get the same list as a short index in their system prompt and read the SKILL.md they need with their own
		// file tools, so skills work there too.
		ctx.context.provide(async (req) => {
			if (paritySupport(req.runtime, "skillsNative") === "full") return undefined;
			const disabled = new Set((await state.read()).disabled);
			const all = [
				...[...shippedSkills(), ...ownSkills()].filter((s) => !disabled.has(s.name)),
				...loadSkillsFromDir({ dir: join(ctx.agentDir, "skills") }).skills,
				...loadSkillsFromDir({ dir: resolve(req.cwd, ".pi", "skills") }).skills,
			].filter((s) => !s.disableModelInvocation);
			const seen = new Set<string>();
			const lines = all.filter((s) => !seen.has(s.name) && seen.add(s.name)).map((s) => `- ${s.name}: ${s.description.replace(/\s+/g, " ").slice(0, 300)} (${s.filePath})`);
			if (!lines.length) return undefined;
			return { static: { sections: { prometheus_skills: ["# Skills", "When a task matches one of these skills, read its SKILL.md first and follow it. Paths are absolute.", ...lines].join("\n") } } };
		});

		ctx.rpc("list", async (): Promise<SkillInfo[]> => {
			const disabled = new Set((await state.read()).disabled);
			const meta = await readMeta();
			const toInfo = (s: Skill, scope: SkillInfo["scope"]): SkillInfo => {
				let tokens: Pick<SkillInfo, "descTokens" | "bodyTokens"> = {};
				try {
					tokens = skillTokens(readFileSync(s.filePath, "utf8"), s.name, s.description);
				} catch {
					// An unreadable file simply has no estimate.
				}
				const own = scope === "bambao";
				const mine = meta[s.name];
				return {
					name: s.name,
					description: s.description,
					title: builtinMeta.get(s.name)?.title,
					path: s.filePath,
					scope,
					enabled: scope !== "bambao" && scope !== "builtin" ? true : !disabled.has(s.name),
					editable: own,
					modelInvocation: !s.disableModelInvocation,
					...tokens,
					...(own && mine?.origin ? { origin: mine.origin, modified: isModified(s.baseDir, mine) } : {}),
					...(own && existsSync(join(backups, s.name)) ? { hasBackup: true } : {}),
				};
			};
			return [
				...shippedSkills().map((s) => toInfo(s, "builtin")),
				...ownSkills().map((s) => toInfo(s, "bambao")),
				...loadSkillsFromDir({ dir: join(ctx.agentDir, "skills") }).skills.map((s) => toInfo(s, "user")),
				...loadSkillsFromDir({ dir: resolve(ctx.cwd, ".pi", "skills") }).skills.map((s) => toInfo(s, "project")),
			];
		});

		// What the personal home page offers: the shipped capabilities a newcomer would never guess are there.
		// Only the cards' own text; the SKILL.md bodies stay on disk until the model actually needs one.
		ctx.rpc("catalog", async (): Promise<SkillCard[]> => {
			const disabled = new Set((await state.read()).disabled);
			return BUILTIN_SKILLS.filter((s) => s.offered && s.category && !disabled.has(s.name)).map((s) => ({
				name: s.name,
				title: s.title ?? s.name,
				tagline: s.tagline ?? "",
				category: s.category as SkillCard["category"],
				examples: s.examples ?? [],
			}));
		});

		ctx.rpc("get", async (params): Promise<SkillDocument> => {
			const name = requireSkillName(params.name);
			return { name, content: await readFile(join(skillDir(name), "SKILL.md"), "utf8") };
		});

		ctx.rpc("create", async (params) => {
			const name = requireSkillName(params.name);
			if (builtinNames.has(name)) throw new Error(`${name} 是内置技能名，请换一个名称`);
			const description = typeof params.description === "string" ? params.description.trim() : "";
			if (!description) throw new Error("请填写技能描述：模型依据它决定何时使用该技能");
			const dir = skillDir(name);
			if (existsSync(dir)) throw new Error(`技能已存在：${name}`);
			const body = typeof params.body === "string" && params.body.trim() ? params.body : `# ${name}\n\n在此描述步骤与约束。`;
			const content = renderSkill(name, description, body, params.modelInvocation !== false);
			checkSkillDocument(name, content);
			await mkdir(dir, { recursive: true });
			await writeFile(join(dir, "SKILL.md"), content, "utf8");
			await ctx.reloadSessions();
			return null;
		});

		ctx.rpc("save", async (params) => {
			const name = requireSkillName(params.name);
			if (typeof params.content !== "string") throw new Error("缺少 content");
			checkSkillDocument(name, params.content);
			const file = join(skillDir(name), "SKILL.md");
			if (!existsSync(file)) throw new Error(`技能不存在：${name}`);
			await writeFile(file, params.content, "utf8");
			await ctx.reloadSessions();
			return null;
		});

		ctx.rpc("toggle", async (params) => {
			const name = requireSkillName(params.name);
			await state.update((s) => {
				const disabled = new Set(s.disabled);
				if (params.enabled === false) disabled.add(name);
				else disabled.delete(name);
				return { disabled: [...disabled] };
			});
			await ctx.reloadSessions();
			return null;
		});

		/**
		 * Links the enabled skills into another agent's skill directory (Claude Code: ~/.claude/skills), so agents that
		 * discover skills by themselves get Bambao's library without copying it. Only links this plugin creates are
		 * removed again; files the user put there are never touched.
		 */
		ctx.rpc("exportTo", async (params) => {
			const target = params.target === "claude" ? join(homedir(), ".claude", "skills") : typeof params.targetDir === "string" && params.targetDir ? params.targetDir : undefined;
			if (!target) throw new Error("请选择导出目标（claude 或 targetDir）");
			await mkdir(target, { recursive: true });
			const disabled = new Set((await state.read()).disabled);
			const skills = [...shippedSkills(), ...ownSkills()].filter((s) => !disabled.has(s.name));
			const wanted = new Map(skills.map((s) => [s.name, s.baseDir]));
			const linked: string[] = [];
			const skipped: string[] = [];
			for (const [name, baseDir] of wanted) {
				const link = join(target, name);
				let existing: string | undefined;
				try {
					existing = await readlink(link);
				} catch {
					existing = existsSync(link) ? "file" : undefined;
				}
				if (existing === resolve(baseDir)) {
					linked.push(name);
					continue;
				}
				if (existing !== undefined) {
					skipped.push(name);
					continue;
				}
				try {
					await symlink(resolve(baseDir), link, process.platform === "win32" ? "junction" : "dir");
					linked.push(name);
				} catch {
					// Windows without developer mode cannot create symlinks; fall back to a copy of the folder.
					await cp(resolve(baseDir), link, { recursive: true }).catch(() => undefined);
					if (existsSync(link)) linked.push(name);
					else skipped.push(name);
				}
			}
			return { target, linked, skipped, count: linked.length };
		});

		const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

		// Import skills from a .zip the user picked (sent as base64). One archive may hold several skills.
		ctx.rpc("importZip", async (params): Promise<SkillImportResult> => {
			if (typeof params.data !== "string" || !params.data) throw new Error("缺少压缩包内容");
			const buf = Buffer.from(params.data, "base64");
			if (buf.length > MAX_ZIP_BYTES) throw new Error("压缩包过大（上限 20MB）");
			const fileName = typeof params.fileName === "string" ? params.fileName : "";
			const fallbackName = fileName.replace(/\.zip$/i, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "imported-skill";
			const result = await installSkillFiles(readZip(buf), { library, reserved: builtinNames, overwrite: params.overwrite === true, fallbackName });
			if (result.installed.length) await ctx.reloadSessions();
			return result;
		});

		/** Downloads one repository folder into the library and remembers where it came from. */
		const installFrom = async (src: MarketSource, path: string, overwrite: boolean): Promise<SkillImportResult> => {
			const files = await downloadSkill(src, path);
			const result = await installSkillFiles(files, { library, reserved: builtinNames, overwrite, fallbackName: "skill" });
			for (const name of result.installed) await recordOrigin(name, src, path);
			if (result.installed.length) await ctx.reloadSessions();
			return result;
		};

		ctx.rpc("marketList", async (params): Promise<SkillMarketPage> => {
			const all = await allSources();
			// The client asks per source so slow repositories do not hold back the quick ones.
			const sources = typeof params.source === "string" ? all.filter((x) => x.id === params.source) : all;
			if (typeof params.source === "string" && sources.length === 0) throw new Error("该来源未在市场配置中");
			const fresh = params.refresh === true;
			const have = new Set(ownSkills().map((x) => x.name));
			const errors: SkillMarketPage["errors"] = [];
			const lists = await Promise.all(sources.map((src) => listSource(src, fresh).catch((err: unknown) => (errors.push({ source: src.id, message: errText(err) }), []))));
			return { items: lists.flat().map((i) => ({ ...i, installed: have.has(i.name) })), sources: all.map((x) => x.id), errors };
		});

		ctx.rpc("marketSources", async (): Promise<string[]> => (await allSources()).map((x) => x.id));

		ctx.rpc("marketInstall", async (params): Promise<SkillImportResult> => {
			const src = (await allSources()).find((x) => x.id === params.source);
			if (!src) throw new Error("该来源未在市场配置中");
			if (typeof params.path !== "string" || !params.path) throw new Error("缺少技能路径");
			return installFrom(src, params.path, params.overwrite === true);
		});

		ctx.rpc("delete", async (params) => {
			const name = requireSkillName(params.name);
			if (builtinNames.has(name)) throw new Error("内置技能不能删除，可以在列表中停用");
			const dir = skillDir(name);
			if (!existsSync(dir)) throw new Error(`技能不存在：${name}`);
			const description = ownSkills().find((x) => x.name === name)?.description ?? "";
			await moveToTrash(trashDir, dir, name, description, (await readMeta())[name]);
			await setMeta(name, undefined);
			await state.update((s) => ({ ...s, disabled: s.disabled.filter((n) => n !== name) }));
			await ctx.reloadSessions();
			return null;
		});

		ctx.rpc("trashList", (): Promise<SkillTrashItem[]> => listTrash(trashDir));
		ctx.rpc("trashRestore", async (params) => {
			if (typeof params.id !== "string") throw new Error("缺少回收站条目");
			const { name, meta } = await restoreFromTrash(trashDir, params.id, library);
			if (meta) await setMeta(name, meta);
			await ctx.reloadSessions();
			return { name };
		});
		ctx.rpc("trashPurge", async (params) => ({ removed: await purgeTrash(trashDir, typeof params.id === "string" ? params.id : undefined) }));

		// ---- repositories the user subscribes to ----
		ctx.rpc("repoList", async (): Promise<SkillRepo[]> => {
			const custom = new Set((await state.read()).repos ?? []);
			return (await allSources()).map((x) => ({ id: x.id, custom: custom.has(x.id) }));
		});
		ctx.rpc("repoAdd", async (params) => {
			const raw = typeof params.repo === "string" ? params.repo.trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/$/, "") : "";
			const [src] = parseSources([raw]);
			if (!src) throw new Error("仓库格式应为 owner/repo，或 GitHub 仓库地址");
			// Fail now, with the reason, rather than leave a dead entry in the list.
			const found = await listSource(src, true);
			if (found.length === 0) throw new Error("这个仓库里没有找到技能（需要包含 SKILL.md 的文件夹）");
			await state.update((s) => ({ ...s, repos: [...new Set([...(s.repos ?? []), src.id])] }));
			return { id: src.id, count: found.length };
		});
		ctx.rpc("repoRemove", async (params) => {
			await state.update((s) => ({ ...s, repos: (s.repos ?? []).filter((x) => x !== params.repo) }));
			return null;
		});

		// ---- updates and backups ----
		const originOf = async (name: string) => {
			const meta = (await readMeta())[name];
			if (!meta?.origin) throw new Error("这个技能不是从仓库安装的，没有可检查的来源");
			return { meta, origin: meta.origin, src: sourceOf(meta.origin.repo, meta.origin.ref), path: meta.origin.path };
		};
		const preview = async (name: string, fresh: boolean): Promise<SkillUpdatePreview> => {
			const { meta, src, path } = await originOf(name);
			const remote = stripRoot(await downloadSkill(src, path, fresh));
			return { name, ...planUpdate(skillDir(name), meta.hashes, remote) };
		};

		ctx.rpc("checkUpdates", async (): Promise<{ name: string; hasUpdate: boolean; error?: string }[]> => {
			const meta = await readMeta();
			const names = ownSkills().map((x) => x.name).filter((n) => meta[n]?.origin);
			const refreshed = new Set<string>();
			const out: { name: string; hasUpdate: boolean; error?: string }[] = [];
			for (const name of names) {
				const mine = meta[name];
				const o = mine?.origin;
				if (!mine || !o) continue;
				const key = `${o.repo}@${o.ref}`;
				try {
					const p = await preview(name, !refreshed.has(key));
					refreshed.add(key);
					out.push({ name, hasUpdate: p.hasUpdate });
					await setMeta(name, { ...mine, origin: { ...o, checkedAt: Date.now() } });
				} catch (err) {
					out.push({ name, hasUpdate: false, error: errText(err) });
				}
			}
			return out;
		});

		ctx.rpc("updatePreview", async (params): Promise<SkillUpdatePreview> => preview(requireSkillName(params.name), true));

		ctx.rpc("updateApply", async (params) => {
			const name = requireSkillName(params.name);
			const { meta, origin, src, path } = await originOf(name);
			const remote = stripRoot(await downloadSkill(src, path, false));
			const dir = skillDir(name);
			await backupSkill(backups, name, dir);
			await applyUpdate(dir, meta.hashes, remote, params.keepLocal === true);
			await setMeta(name, { origin: { ...origin, checkedAt: Date.now() }, hashes: hashFiles(remote) });
			await ctx.reloadSessions();
			return null;
		});

		ctx.rpc("restorePrevious", async (params) => {
			const name = requireSkillName(params.name);
			if (!(await restoreBackup(backups, name, skillDir(name)))) throw new Error("没有可恢复的旧版本");
			// What is on disk now is an older install: its baseline is unknown, so treat it as the user's own copy.
			const meta = (await readMeta())[name];
			if (meta) await setMeta(name, { ...meta, hashes: hashDir(skillDir(name)) });
			await ctx.reloadSessions();
			return { remaining: (await listBackups(backups, name)).length };
		});

		// ---- more places to find skills ----
		ctx.rpc("searchPublic", async (params): Promise<SkillPublicHit[]> => {
			const have = new Set(ownSkills().map((x) => x.name));
			return (await searchSkillsSh(typeof params.query === "string" ? params.query : "")).map((h) => ({ ...h, installed: have.has(h.skillId) || have.has(h.name) }));
		});
		ctx.rpc("installPublic", async (params): Promise<SkillImportResult> => {
			if (typeof params.source !== "string" || typeof params.skillId !== "string") throw new Error("缺少来源或技能名");
			const src = sourceOf(params.source, "HEAD");
			const found = (await listSource(src, false)).find((i) => i.path.split("/").pop() === params.skillId || i.name === params.skillId);
			if (!found) throw new Error("在这个仓库里没有找到该技能，可能已被移动");
			return installFrom(src, found.path, params.overwrite === true);
		});
		ctx.rpc("externalList", (): SkillExternal[] => listExternal(new Set(ownSkills().map((x) => x.name))));
		ctx.rpc("externalImport", async (params): Promise<SkillImportResult> => {
			const dir = typeof params.path === "string" ? resolveExternal(params.path) : undefined;
			if (!dir) throw new Error("只能导入其他 Agent 的技能目录里的技能");
			const name = dir.split(/[\\/]/).pop() ?? "skill";
			const result = await installSkillFiles(readFolder(dir, name), { library, reserved: builtinNames, overwrite: false, fallbackName: name });
			if (result.installed.length) await ctx.reloadSessions();
			return result;
		});

	},
});
