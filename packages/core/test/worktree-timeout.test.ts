import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { GitTimeoutError, WorktreeManager } from "../src/worktree.ts";

vi.mock("node:child_process", { spy: true });

it("ends the worktree request when a git helper keeps its pipes open after timeout", async () => {
	vi.useFakeTimers();
	try {
		const child = Object.assign(new EventEmitter(), {
			stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
		});
		vi.mocked(spawn).mockReturnValueOnce(child as never);
		const result = new WorktreeManager("unused").inspect("project");
		const check = expect(result).rejects.toBeInstanceOf(GitTimeoutError);
		await vi.advanceTimersByTimeAsync(120_000);
		await check;
		expect(child.kill).toHaveBeenCalledOnce();
		expect(child.stdin.writableEnded).toBe(true);
		expect(child.stdout.destroyed).toBe(true);
		expect(child.stderr.destroyed).toBe(true);
	} finally {
		vi.useRealTimers();
	}
});
