// Turns a set of files (from a zip or a market download) into skills in the library folder.
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import type { SkillImportResult } from "@bambao/protocol";
import { parseFrontmatter } from "./loader.ts";
import { checkSkillDocument, MAX_SKILL_BYTES, SKILL_NAME } from "./skill-file.ts";

export interface SourceFile {
	path: string;
	data: Buffer;
}

export interface InstallOptions {
	library: string;
	/** Names that belong to shipped skills and may not be replaced. */
	reserved: ReadonlySet<string>;
	overwrite: boolean;
	/** Used as the skill name when the archive's root is the skill itself and its frontmatter has no name. */
	fallbackName: string;
}

/** Folders that hold a SKILL.md; a skill folder is not searched further, same as the loader. */
export function findSkillRoots(files: readonly SourceFile[]): string[] {
	const roots = files.filter((f) => posix.basename(f.path) === "SKILL.md").map((f) => posix.dirname(f.path) === "." ? "" : posix.dirname(f.path));
	return roots.filter((r) => !roots.some((o) => o !== r && (o === "" || r.startsWith(`${o}/`)))).sort();
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);

export async function installSkillFiles(files: readonly SourceFile[], opts: InstallOptions): Promise<SkillImportResult> {
	const roots = findSkillRoots(files);
	if (roots.length === 0) throw new Error("没有找到 SKILL.md：技能压缩包里需要有一个含 SKILL.md 的文件夹");
	const installed: string[] = [];
	const skipped: SkillImportResult["skipped"] = [];

	for (const root of roots) {
		const prefix = root ? `${root}/` : "";
		const own = files.filter((f) => f.path.startsWith(prefix));
		const doc = own.find((f) => f.path === `${prefix}SKILL.md`);
		const label = root ? posix.basename(root) : opts.fallbackName;
		if (!doc) continue;
		if (doc.data.length > MAX_SKILL_BYTES) {
			skipped.push({ name: label, reason: "SKILL.md 过大（上限 256KB）" });
			continue;
		}
		const content = doc.data.toString("utf8");
		const fm = parseFrontmatter(content);
		const name = fm.name?.trim() || slug(label);
		if (!SKILL_NAME.test(name)) {
			skipped.push({ name: label, reason: "技能名只能包含小写字母、数字和单个连字符" });
			continue;
		}
		try {
			checkSkillDocument(name, content);
		} catch (err) {
			skipped.push({ name, reason: err instanceof Error ? err.message : String(err) });
			continue;
		}
		if (opts.reserved.has(name)) {
			skipped.push({ name, reason: "与内置技能同名" });
			continue;
		}
		const dir = join(opts.library, name);
		if (existsSync(dir) && !opts.overwrite) {
			skipped.push({ name, reason: "已存在" });
			continue;
		}
		// Write beside the target first so a failed copy never leaves a half-replaced skill.
		const staging = `${dir}.installing`;
		await rm(staging, { recursive: true, force: true });
		for (const f of own) {
			const target = join(staging, f.path.slice(prefix.length));
			await mkdir(dirname(target), { recursive: true });
			await writeFile(target, f.data);
		}
		await rm(dir, { recursive: true, force: true });
		await rename(staging, dir);
		installed.push(name);
	}
	if (installed.length === 0 && skipped.length === 0) throw new Error("压缩包里没有可安装的技能");
	return { installed, skipped };
}
