// Using another device's agents and models without switching to it. A device we added (a share) answers runtime.list and
// model lists for everything it can run: each agent's own login plus its gateways. A chat started there runs on that
// device with the chosen agent and model; this file holds the pure parts (what to ask, what to send).
import type { ModelRef, RuntimeInfo } from "@bambao/protocol";

/** Which agent and model a chat on another device starts with; absent fields keep that device's defaults. */
export interface RemoteChoice {
	runtime?: RuntimeInfo;
	model?: ModelRef;
}

/** The agent id a session carries: only custom agents need one, the built-ins are identified by their kind. */
export function agentParam(info: Pick<RuntimeInfo, "id" | "kind">): string | undefined {
	return info.id === info.kind ? undefined : info.id;
}

/** The `session.create` params for a chat in `cwd` on another device. PI is the default there, so it adds nothing. */
export function remoteCreateParams(cwd: string, choice?: RemoteChoice): Record<string, unknown> {
	const runtime = choice?.runtime;
	const model = choice?.model;
	if (!runtime || runtime.kind === "pi") return { cwd, ...(model ? { model } : {}) };
	const agent = agentParam(runtime);
	return { cwd, runtime: runtime.kind, ...(agent ? { agent } : {}), ...(model ? { model } : {}) };
}

/** The RPC that lists the models an agent can use on that device (PI has its own list, others report their own). */
export function modelsRequest(runtime: Pick<RuntimeInfo, "id" | "kind">): { method: "model.list"; params: Record<string, never> } | { method: "runtime.models"; params: { runtime: RuntimeInfo["kind"]; agent?: string } } {
	if (runtime.kind === "pi") return { method: "model.list", params: {} };
	const agent = agentParam(runtime);
	return { method: "runtime.models", params: { runtime: runtime.kind, ...(agent ? { agent } : {}) } };
}

/** Agents worth offering: the ones that can run on that device right now. */
export function usableAgents(list: readonly RuntimeInfo[]): RuntimeInfo[] {
	return list.filter((a) => a.health.available);
}
