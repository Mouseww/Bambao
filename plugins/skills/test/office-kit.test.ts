// The embedded Office scripts: they parse as modules, are written beside the skill, and the doc names every script.
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_SKILLS } from "../src/builtin-skills.ts";
import { OFFICE_KIT_SCRIPTS, OFFICE_NODE_DOC } from "../src/builtin/office-kit.ts";

describe("office-node skill", () => {
	it("ships the scripts as files of the skill", () => {
		const skill = BUILTIN_SKILLS.find((s) => s.name === "office-node");
		expect(skill).toBeDefined();
		expect(skill!.offered).toBeUndefined();
		expect(Object.keys(skill!.files).sort()).toEqual(["SKILL.md", "scripts/docx.mjs", "scripts/kit.mjs", "scripts/pptx.mjs", "scripts/xlsx.mjs"]);
	});

	it("documents every script by name", () => {
		for (const name of ["docx", "xlsx", "pptx"]) expect(OFFICE_NODE_DOC).toContain(`scripts/${name}.mjs`);
	});

	it("every script is valid JavaScript and reports usage without arguments", async () => {
		const dir = await mkdtemp(join(tmpdir(), "officekit-"));
		for (const [path, source] of Object.entries(OFFICE_KIT_SCRIPTS)) {
			const file = join(dir, path.replace("scripts/", ""));
			await writeFile(file, source);
			expect(() => execFileSync(process.execPath, ["--check", file], { stdio: "pipe" })).not.toThrow();
		}
		let stderr = "";
		try {
			execFileSync(process.execPath, [join(dir, "docx.mjs")], { stdio: "pipe" });
		} catch (e) {
			stderr = String((e as { stderr: Buffer }).stderr);
		}
		expect(stderr).toContain("Usage: node docx.mjs");
		expect(await readFile(join(dir, "kit.mjs"), "utf8")).toContain("office-kit");
	});

	it("the Office skills tell the model to prefer the Node scripts", () => {
		const docx = BUILTIN_SKILLS.find((s) => s.name === "office-docx");
		expect(docx!.files["SKILL.md"]).toContain("office-node");
	});
});
