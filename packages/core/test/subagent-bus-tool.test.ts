import { describe, expect, it, vi } from "vitest";
import type { SubagentRuntime } from "@bambao/subagents";
import { subagentBusTool } from "../src/agent/bus/subagent-tool.ts";

const fakeRuntime = () => {
	let deliver: ((m: { content: string; details: unknown }) => void) | undefined;
	const runtime = {
		busTool: (fn: typeof deliver) => {
			deliver = fn;
			return { name: "subagent", description: "d", parameters: {}, execute: async () => ({ content: [] }) };
		},
	} as unknown as SubagentRuntime;
	return { runtime, finish: (m: { content: string; details: unknown }) => deliver?.(m) };
};

describe("subagent tool for bus runtimes", () => {
	it("is offered with the session's follow-up channel behind a finished background run", async () => {
		const { runtime, finish } = fakeRuntime();
		const prompt = vi.fn(async () => "queued");
		const tool = subagentBusTool(runtime, { prompt }, undefined);
		expect(tool?.name).toBe("subagent");
		finish({ content: "Background subagents finished.\n\nok", details: {} });
		await vi.waitFor(() => expect(prompt).toHaveBeenCalledWith({ text: "Background subagents finished.\n\nok" }, "followUp"));
	});

	it("is withheld when the chat's files live on another machine, and when there is no subagent runtime", () => {
		const { runtime } = fakeRuntime();
		const session = { prompt: async () => "x" };
		expect(subagentBusTool(runtime, session, { name: "B" })).toBeUndefined();
		expect(subagentBusTool(undefined, session, undefined)).toBeUndefined();
	});

	it("does not throw when the session is gone by the time a run finishes", async () => {
		const { runtime, finish } = fakeRuntime();
		subagentBusTool(runtime, { prompt: async () => Promise.reject(new Error("closed")) }, undefined);
		expect(() => finish({ content: "x", details: {} })).not.toThrow();
		await new Promise((r) => setTimeout(r, 10));
	});
});
