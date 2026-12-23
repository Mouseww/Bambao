import { describe, expect, it } from "vitest";
import { groupSubagents, mergeSubagents, sortSubagents, type SubagentRun } from "../src/index.ts";

const run = (id: string, state: SubagentRun["state"], startedAt: number, endedAt?: number): SubagentRun => ({
	id,
	callId: id,
	agent: id,
	task: "",
	state,
	background: false,
	startedAt,
	...(endedAt !== undefined ? { endedAt } : {}),
	stoppable: state === "running",
});

const runs = [run("done-old", "completed", 1, 10), run("run-old", "running", 2), run("failed", "failed", 5, 20), run("done-new", "completed", 8, 30), run("queued", "queued", 9), run("run-new", "running", 7), run("stopped", "stopped", 4, 15)];
const ids = (by: Parameters<typeof sortSubagents>[1]) => sortSubagents(runs, by).map((r) => r.id);

describe("groupSubagents", () => {
	it("puts agents at work first in delegation order and finished ones after, most recently finished first", () => {
		const { live, done } = groupSubagents(runs);
		expect(live.map((r) => r.id)).toEqual(["run-old", "run-new", "queued"]);
		expect(done.map((r) => r.id)).toEqual(["done-new", "failed", "stopped", "done-old"]);
	});

	it("orders by when the run was delegated, not when a queued run started", () => {
		// c was delegated first but waited in the queue, so its startedAt is the latest.
		const { live } = groupSubagents([{ ...run("c", "running", 50), createdAt: 1 }, { ...run("d", "queued", 5), createdAt: 5 }]);
		expect(live.map((r) => r.id)).toEqual(["c", "d"]);
	});

	it("keeps a batch launched in the same millisecond in its order, #10 after #2", () => {
		const batch = ["call#10", "call#2", "call#1"].map((id) => ({ ...run(id, "running", 7), createdAt: 7 }));
		expect(groupSubagents(batch).live.map((r) => r.id)).toEqual(["call#1", "call#2", "call#10"]);
	});
});

describe("mergeSubagents", () => {
	it("replaces the runs it carries, adds new ones and keeps the rest", () => {
		const before = [run("a", "completed", 1, 2), run("b", "running", 3)];
		const after = mergeSubagents(before, [run("b", "completed", 3, 4), run("c", "queued", 5)]);
		expect(after.map((r) => [r.id, r.state])).toEqual([["a", "completed"], ["b", "completed"], ["c", "queued"]]);
		expect(after[0]).toBe(before[0]);
		expect(before[1]?.state).toBe("running");
	});
});

describe("sortSubagents", () => {
	it("by status: live first, then failed, stopped, completed; newest launch first within a group", () => {
		expect(ids("status")).toEqual(["run-new", "run-old", "queued", "failed", "stopped", "done-new", "done-old"]);
	});

	it("by start time: newest launch first", () => {
		expect(ids("started")).toEqual(["queued", "done-new", "run-new", "failed", "stopped", "run-old", "done-old"]);
	});

	it("by finish time: live agents on top, then the most recently finished", () => {
		expect(ids("ended")).toEqual(["queued", "run-new", "run-old", "done-new", "failed", "stopped", "done-old"]);
	});

	it("does not mutate its input and is stable for equal keys", () => {
		const input = [run("b", "running", 1), run("a", "running", 1)];
		const out = sortSubagents(input, "status");
		expect(input.map((r) => r.id)).toEqual(["b", "a"]);
		expect(out.map((r) => r.id)).toEqual(["a", "b"]);
	});
});
