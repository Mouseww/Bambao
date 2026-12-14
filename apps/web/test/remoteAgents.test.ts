import type { RuntimeInfo } from "@bambao/protocol";
import { describe, expect, it } from "vitest";
import { agentParam, modelsRequest, remoteCreateParams, usableAgents } from "../src/lib/remoteAgents.ts";

const agent = (id: string, kind: RuntimeInfo["kind"], available = true): RuntimeInfo => ({ id, name: id, kind, health: { available }, capabilities: {} as RuntimeInfo["capabilities"] });

describe("remote agents", () => {
	it("starts with the device defaults when nothing is chosen", () => {
		expect(remoteCreateParams("/w")).toEqual({ cwd: "/w" });
	});
	it("sends the agent kind, custom agent id and model", () => {
		const model = { provider: "gw1", id: "m" };
		expect(remoteCreateParams("/w", { runtime: agent("claude-code", "claude-code"), model })).toEqual({ cwd: "/w", runtime: "claude-code", model });
		expect(remoteCreateParams("/w", { runtime: agent("mine", "codex") })).toEqual({ cwd: "/w", runtime: "codex", agent: "mine" });
	});
	it("keeps PI implicit but still passes its model", () => {
		expect(remoteCreateParams("/w", { runtime: agent("pi", "pi"), model: { provider: "p", id: "x" } })).toEqual({ cwd: "/w", model: { provider: "p", id: "x" } });
	});
	it("asks the right model list", () => {
		expect(modelsRequest(agent("pi", "pi"))).toEqual({ method: "model.list", params: {} });
		expect(modelsRequest(agent("mine", "codex"))).toEqual({ method: "runtime.models", params: { runtime: "codex", agent: "mine" } });
		expect(agentParam(agent("codex", "codex"))).toBeUndefined();
	});
	it("offers only available agents", () => {
		expect(usableAgents([agent("pi", "pi"), agent("codex", "codex", false)]).map((a) => a.id)).toEqual(["pi"]);
	});
});
