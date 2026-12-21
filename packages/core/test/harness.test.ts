import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TODO_TOOL } from "@bambao/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ANCHOR_CUSTOM_TYPE, anchorText, summarizedUserMessages, withAnchor } from "../src/agent/pi/harness/anchor.ts";
import type { BranchEntry } from "../src/agent/pi/harness/branch.ts";
import { detectCheckCommand, isCheckCommand } from "../src/agent/pi/harness/check-command.ts";
import { isCorrection } from "../src/agent/pi/harness/metrics.ts";
import { ReadGuard, type StatFn } from "../src/agent/pi/harness/read-guard.ts";
import { gateMessage, LOOKUP_NUDGE_AT, RunState } from "../src/agent/pi/harness/run-state.ts";
import { lastTodos, todoSection } from "../src/agent/pi/harness/todo-context.ts";
import { deferDefinition, isCodingProject } from "../src/agent/pi/harness/tool-groups.ts";
import { workingRules } from "../src/agent/working-rules.ts";

const user = (id: string, text: string): BranchEntry => ({ type: "message", id, message: { role: "user", content: text } });
const assistant = (id: string, text: string): BranchEntry => ({ type: "message", id, message: { role: "assistant", content: [{ type: "text", text }] } });
const custom = (id: string): BranchEntry => ({ type: "custom_message", id, message: { role: "custom", content: "automation note" } });
const compaction = (id: string, firstKeptEntryId: string): BranchEntry => ({ type: "compaction", id, firstKeptEntryId });
const todoResult = (id: string, todos: unknown, isError = false): BranchEntry => ({ type: "message", id, message: { role: "toolResult", toolName: TODO_TOOL, isError, details: { todos } } });

describe("task anchor", () => {
	it("collects only the user messages the newest compaction summarized, oldest first", () => {
		const branch = [user("u1", "改 A，别动 B"), assistant("a1", "ok"), custom("c1"), user("u2", "顺便加测试"), user("u3", "kept"), compaction("k1", "u3")];
		expect(summarizedUserMessages(branch)).toEqual(["改 A，别动 B", "顺便加测试"]);
	});

	it("returns nothing without a compaction", () => {
		expect(summarizedUserMessages([user("u1", "hi")])).toEqual([]);
		expect(anchorText([])).toBeUndefined();
	});

	it("keeps the first and newest messages when over budget and says how many it dropped", () => {
		const big = "x".repeat(1_900);
		const text = anchorText(["first", ...Array.from({ length: 10 }, (_, i) => `${i}${big}`)]);
		expect(text).toContain("--- 1\nfirst");
		expect(text).toContain("earlier message(s) omitted");
		expect(text).toContain(`9${big.slice(0, 10)}`);
	});

	it("clips one very long message", () => {
		expect(anchorText(["y".repeat(5_000)])).toContain("[...]");
	});

	it("places the anchor right after the compaction summary", () => {
		const messages = [{ role: "compactionSummary" }, { role: "user" }];
		const out = withAnchor(messages, "anchor", 1);
		expect(out.map((m) => m.role)).toEqual(["compactionSummary", "custom", "user"]);
		expect(out[1]).toMatchObject({ customType: ANCHOR_CUSTOM_TYPE, content: "anchor", display: false });
		expect(withAnchor([{ role: "user" }], "anchor")).toHaveLength(1);
	});
});

describe("todo re-injection", () => {
	const list = [
		{ content: "Read code", status: "completed" },
		{ content: "Write fix", status: "in_progress" },
		{ content: "Run tests", status: "pending" },
	];

	it("reads the newest successful list and renders the open one", () => {
		const branch = [todoResult("t1", [{ content: "old", status: "pending" }]), todoResult("t2", list), todoResult("t3", list.slice(0, 1), true)];
		const todos = lastTodos(branch);
		expect(todos?.map((t) => t.content)).toEqual(["Read code", "Write fix", "Run tests"]);
		const section = todoSection(todos);
		expect(section).toContain("2. [>] Write fix");
		expect(section).toContain("3. [ ] Run tests");
	});

	it("says nothing when every item is done or there is no list", () => {
		expect(todoSection(lastTodos([todoResult("t1", [{ content: "a", status: "completed" }])]))).toBeUndefined();
		expect(todoSection(lastTodos([user("u1", "hi")]))).toBeUndefined();
	});
});

describe("read guard", () => {
	let files: Map<string, { mtimeMs: number; size: number }>;
	const statOf: StatFn = async (p) => files.get(p.toLowerCase());
	const cwd = resolve("/proj");
	const aKey = resolve(cwd, "a.ts").toLowerCase();
	beforeEach(() => {
		files = new Map([[aKey, { mtimeMs: 1, size: 10 }]]);
	});

	it("blocks an edit of a file not read in this session", async () => {
		const guard = new ReadGuard(statOf, "win32");
		expect(await guard.check("edit", "a.ts", cwd)).toMatch(/not read a\.ts/);
		expect(await guard.check("write", "a.ts", cwd)).toMatch(/already exists/);
	});

	it("allows it after a read, also with different path casing", async () => {
		const guard = new ReadGuard(statOf, "win32");
		await guard.remember("a.ts", cwd);
		expect(await guard.check("edit", resolve(cwd, "a.ts").toUpperCase(), cwd)).toBeUndefined();
	});

	it("blocks again when the file changed after the read", async () => {
		const guard = new ReadGuard(statOf, "win32");
		await guard.remember("a.ts", cwd);
		files.set(aKey, { mtimeMs: 2, size: 12 });
		expect(await guard.check("edit", "a.ts", cwd)).toMatch(/changed since you last read/);
	});

	it("lets new files and other tools through", async () => {
		const guard = new ReadGuard(statOf, "win32");
		expect(await guard.check("write", "new.ts", cwd)).toBeUndefined();
		expect(await guard.check("read", "a.ts", cwd)).toBeUndefined();
	});
});

describe("run state and done gate", () => {
	it("is unchecked after an edit until a check command runs", () => {
		const run = new RunState();
		run.toolDone("edit", { path: "src/a.ts" }, false, "subagent");
		expect(run.unchecked).toBe(true);
		run.toolDone("bash", { command: "git status" }, false, "subagent");
		expect(run.unchecked).toBe(true);
		run.toolDone("bash", { command: "pnpm typecheck" }, false, "subagent");
		expect(run.unchecked).toBe(false);
		run.toolDone("write", { path: "src/b.ts" }, false, "subagent");
		expect(run.unchecked).toBe(true);
		expect(run.changed).toEqual(["src/a.ts", "src/b.ts"]);
	});

	it("counts failed edits without treating them as changes", () => {
		const run = new RunState();
		run.toolDone("edit", { path: "a.ts" }, true, "subagent");
		expect(run.editFails).toBe(1);
		expect(run.unchecked).toBe(false);
	});

	it("reminds about scout once, at the threshold, only if nothing was delegated", () => {
		const run = new RunState();
		const hits = Array.from({ length: LOOKUP_NUDGE_AT + 3 }, () => run.toolDone("read", { path: "x" }, false, "subagent"));
		expect(hits.filter(Boolean)).toHaveLength(1);
		expect(hits[LOOKUP_NUDGE_AT - 1]).toBe(true);
		const delegated = new RunState();
		delegated.toolDone("subagent", {}, false, "subagent");
		expect(Array.from({ length: LOOKUP_NUDGE_AT }, () => delegated.toolDone("grep", {}, false, "subagent")).some(Boolean)).toBe(false);
	});

	it("builds a gate message only for what is missing", () => {
		expect(gateMessage({ unchecked: false, changed: [], command: undefined, openTodos: [] })).toBeUndefined();
		const both = gateMessage({ unchecked: true, changed: ["a.ts"], command: "pnpm typecheck", commandDir: "/repo/pkg", openTodos: ["Run tests"] });
		expect(both).toContain("Run `pnpm typecheck` in /repo/pkg");
		expect(both).toContain("unfinished items: Run tests");
		expect(gateMessage({ unchecked: true, changed: ["a.ts"], command: undefined, openTodos: [] })).toContain("narrowest check");
	});

	it("recognises check commands", () => {
		for (const c of ["pnpm test", "npx tsc --noEmit", "cargo check", "go vet ./...", "pytest -q", "pnpm -r typecheck"]) expect(isCheckCommand(c)).toBe(true);
		for (const c of ["git status", "ls -la", "cat a.ts"]) expect(isCheckCommand(c)).toBe(false);
	});
});

describe("filesystem detection", () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "bambao-harness-"));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("finds the package script and the monorepo's package manager", async () => {
		await writeFile(join(dir, "pnpm-lock.yaml"), "");
		await writeFile(join(dir, "package.json"), JSON.stringify({ scripts: { typecheck: "pnpm -r typecheck" } }));
		await mkdir(join(dir, "packages", "core", "src"), { recursive: true });
		await writeFile(join(dir, "packages", "core", "package.json"), JSON.stringify({ scripts: { test: "vitest" } }));
		const found = await detectCheckCommand([join(dir, "packages", "core", "src", "a.ts")], dir);
		expect(found).toEqual({ command: "pnpm test", dir: join(dir, "packages", "core") });
		expect(await detectCheckCommand(["a.ts"], dir)).toEqual({ command: "pnpm typecheck", dir });
	});

	it("returns undefined when the project has no known check", async () => {
		expect(await detectCheckCommand(["a.txt"], dir)).toBeUndefined();
	});

	it("tells code projects from studio folders and plain folders", async () => {
		expect(await isCodingProject(dir)).toBe(false);
		await writeFile(join(dir, "package.json"), "{}");
		expect(await isCodingProject(dir)).toBe(true);
		await mkdir(join(dir, "works"));
		expect(await isCodingProject(dir)).toBe(false);
	});
});

describe("tool groups", () => {
	it("defers tools of non-coding plugins into their namespace", () => {
		expect(deferDefinition({ name: "novel_write_chapter" }, "studio")).toMatchObject({ exposure: "deferred", namespace: { name: "studio" } });
	});

	it("leaves coding plugins and explicit exposures alone", () => {
		const todo = { name: TODO_TOOL };
		expect(deferDefinition(todo, "todos")).toBe(todo);
		const explicit = { name: "x", exposure: "direct" };
		expect(deferDefinition(explicit, "studio")).toBe(explicit);
	});
});

describe("working rules and corrections", () => {
	it("gives every runtime the same working rules section", async () => {
		for (const runtime of ["pi", "claude-code"] as const) {
			const out = await workingRules({ prompt: "", cwd: "/", runtime });
			expect(Object.keys(out?.static?.sections ?? {})).toEqual(["working_rules"]);
		}
	});

	it("spots corrections", () => {
		expect(isCorrection("不对，我说的是另一个文件")).toBe(true);
		expect(isCorrection("That's not what I asked")).toBe(true);
		expect(isCorrection("继续")).toBe(false);
	});
});
