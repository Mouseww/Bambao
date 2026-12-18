import { describe, expect, it } from "vitest";
import { extraTools } from "../src/pi-runner.ts";

describe("extraTools", () => {
	it("adds nothing without host extensions", () => {
		expect(extraTools(["bash", "read"], false)).toEqual([]);
	});
	it("gives bash its poll and kill tools, and any read or command tool the batch", () => {
		expect(extraTools(["bash"], true)).toEqual(["shell_poll", "shell_kill", "batch"]);
		expect(extraTools(["read", "grep"], true)).toEqual(["batch"]);
	});
	it("leaves a write-only agent alone", () => {
		expect(extraTools(["edit", "write"], true)).toEqual([]);
		expect(extraTools([], true)).toEqual([]);
	});
});
