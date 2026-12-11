// Skills that other agents keep in their own folders. Read only: Bambao lists them and can copy one into its library, but
// never edits or switches them, because those agents load their folders themselves.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { SkillExternal } from "@bambao/protocol";
import { loadSkillsFromDir } from "./loader.ts";

export function externalRoots(home = homedir()): { agent: string; dir: string }[] {
	return [
		{ agent: "Claude Code", dir: join(home, ".claude", "skills") },
		{ agent: "Codex", dir: join(home, ".codex", "skills") },
		{ agent: "Agents", dir: join(home, ".agents", "skills") },
	];
}

export function listExternal(have: ReadonlySet<string>, home = homedir()): SkillExternal[] {
	const out: SkillExternal[] = [];
	for (const { agent, dir } of externalRoots(home)) {
		if (!existsSync(dir)) continue;
		for (const s of loadSkillsFromDir({ dir }).skills) out.push({ name: s.name, description: s.description, agent, path: s.baseDir, installed: have.has(s.name) });
	}
	return out;
}

/** The skill folder behind `path`, only when it lies inside one of the known agent folders. */
export function resolveExternal(path: string, home = homedir()): string | undefined {
	const target = resolve(path);
	return externalRoots(home).some((r) => target.startsWith(resolve(r.dir) + sep)) ? target : undefined;
}
