// The runtime of one agent on another machine (a "device"). Chats are created and reopened here; the agent itself runs
// there, so probing, model lists and deletion are questions put to that machine.
import { hostname } from "node:os";
import { AppError, type GatewayConfig, type ModelInfo, type RuntimeHealth, type RuntimeInfo, type RuntimeKind, type UsageStats } from "@bambao/protocol";
import type { AgentRuntime, GatewayChoice, NativeSessionInfo, ResumeInit, RuntimeSession, SessionInit, SessionRef } from "../types.ts";
import type { Devices } from "./devices.ts";
import type { PeerLender } from "./lender.ts";
import { RemoteAgentSession } from "./remote-session.ts";

export interface RemoteRuntimeDeps {
	devices: Devices;
	lender: () => PeerLender | undefined;
	deviceId: string;
	agentId: string;
	kind: RuntimeKind;
}

export class RemoteAgentRuntime implements AgentRuntime {
	readonly kind: RuntimeKind;
	private readonly d: RemoteRuntimeDeps;

	constructor(d: RemoteRuntimeDeps) {
		this.d = d;
		this.kind = d.kind;
	}

	private async agent(): Promise<RuntimeInfo> {
		const { state, agents } = await this.d.devices.agentsOf(this.d.deviceId);
		const found = agents.find((a) => a.id === this.d.agentId);
		if (found) return found;
		throw new AppError(state === "offline" ? "deviceUnreachable" : "notFound", { what: this.d.agentId });
	}

	async probe(): Promise<RuntimeHealth> {
		const { state, agents } = await this.d.devices.agentsOf(this.d.deviceId);
		if (state === "offline") return { available: false, reason: "offline" };
		const found = agents.find((a) => a.id === this.d.agentId);
		return found ? found.health : { available: false, reason: "unavailable" };
	}

	async listModels(_gateway: GatewayChoice): Promise<ModelInfo[]> {
		return this.listAllModels();
	}

	/** Everything the agent can use on that machine: its own login plus its gateways. */
	async listAllModels(_gateways?: GatewayConfig[]): Promise<ModelInfo[]> {
		const link = this.d.devices.link(this.d.deviceId);
		return link.rpc("runtime.models", { runtime: this.d.kind, ...(this.d.agentId === this.d.kind ? {} : { agent: this.d.agentId }) });
	}

	private async open(init: SessionInit, id: string, cwd: string, extra: { remoteId?: string; name?: string; model?: { provider: string; id: string } }): Promise<RemoteAgentSession> {
		const lender = this.d.lender();
		if (!lender) throw new AppError("peerNoAddress");
		const device = this.d.devices.get(this.d.deviceId);
		if (!device) throw new AppError("deviceNotFound");
		const session = new RemoteAgentSession({
			id,
			cwd,
			agent: await this.agent(),
			link: this.d.devices.link(this.d.deviceId),
			lender,
			init,
			selfName: hostname(),
			reach: device.url,
			...(extra.remoteId ? { remoteId: extra.remoteId } : {}),
			...(extra.name ? { name: extra.name } : {}),
			...(extra.model ? { model: extra.model } : {}),
		});
		try {
			await session.start();
		} catch (err) {
			lender.close(session.grantId());
			throw err;
		}
		init.hooks?.created?.(session);
		return session;
	}

	create(init: SessionInit): Promise<RuntimeSession> {
		return this.open(init, crypto.randomUUID(), init.cwd, init.model ? { model: init.model } : {});
	}

	resume(ref: SessionRef, init: ResumeInit): Promise<RuntimeSession> {
		if (!ref.cwd) throw new AppError("sessionNotFound", { id: ref.id });
		return this.open({ ...init, cwd: ref.cwd }, ref.id, ref.cwd, { remoteId: ref.nativeId, ...(ref.name ? { name: ref.name } : {}) });
	}

	async listNative(): Promise<NativeSessionInfo[]> {
		// The chats live in this machine's own index; the other machine's list is not ours to import.
		return [];
	}

	/** Deleting the chat ends the other machine's copy and takes the folder back. */
	async deleteNative(ref: SessionRef): Promise<void> {
		this.d.lender()?.close(`peer-${ref.id}`);
		await this.d.devices.link(this.d.deviceId).rpc("session.delete", { sessionId: ref.nativeId }).catch(() => undefined);
	}

	/** Spent on the other machine's login, so it is counted there, not here. */
	async collectUsage(days: number): Promise<UsageStats> {
		return { days, sessions: 0, totals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, requests: 0 }, byModel: [], byDay: [] };
	}
}
