// A chat of this machine whose agent runs on another machine (its Claude Code or Codex login and models). The chat, its
// folder and its approvals stay here; messages go to the other machine, which drives the agent there, and the agent's
// files and commands come back to this machine through a per-chat MCP grant (see ../peer.ts and the PeerLender).
import {
	AppError,
	type ChatMessage,
	type CommandInfo,
	type MessageRef,
	type ModelRef,
	type PermissionMode,
	type PromptDisposition,
	type RuntimeCapabilities,
	type RuntimeInfo,
	type ServerFrame,
	type SessionEvent,
	type SessionSnapshot,
	type SessionStats,
	type ThinkingLevel,
	type ToolInfo,
} from "@bambao/protocol";
import type { BeforeCall } from "../bus/tool-bus.ts";
import { agentParam } from "./agent-param.ts";
import type { PeerLink } from "./link.ts";
import type { PeerLender } from "./lender.ts";
import type { PromptDelivery, RuntimeSession, RuntimeSnapshot, SessionHooks, SessionInit, SessionRef, UserInput } from "../types.ts";

const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(["read", "grep", "find", "ls"]);

export interface RemoteSessionOptions {
	/** This chat's id here. */
	id: string;
	/** The other machine's own session id; set when an existing one is reopened. */
	remoteId?: string;
	cwd: string;
	name?: string;
	agent: RuntimeInfo;
	link: PeerLink;
	lender: PeerLender;
	init: SessionInit;
	model?: ModelRef;
	/** Name this machine goes by on the other one. */
	selfName: string;
	/** Address of the other machine, for choosing how it reaches this one. */
	reach: string;
}

const zeroStats = (): SessionStats => ({
	contextTokens: 0,
	contextEstimated: true,
	contextWindow: 0,
	contextPercent: null,
	breakdown: { system: 0, tools: 0, user: 0, assistant: 0, toolResults: 0, other: 0 },
	totalCost: 0,
	inputTokens: 0,
	outputTokens: 0,
	cacheReadTokens: 0,
	cacheWriteTokens: 0,
});

/** What the guard of a chat does with a call from the other machine's agent: the chat's own permission gate decides. */
export function peerGuard(gate: SessionInit["permission"], cwd: () => string): BeforeCall {
	return async ({ name, args }) => {
		const input = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
		const verdict = await gate.evaluate({ toolName: name, input, readOnly: READ_ONLY_TOOLS.has(name), cwd: cwd() });
		return verdict ? { allow: false, reason: verdict.reason } : { allow: true };
	};
}

export class RemoteAgentSession implements RuntimeSession {
	readonly id: string;
	readonly capabilities: RuntimeCapabilities;
	cwd: string;
	private remoteIdValue = "";
	private streaming = false;
	private messagesCache: ChatMessage[] = [];
	private state: Pick<SessionSnapshot, "model" | "thinkingLevel" | "availableThinkingLevels" | "queue"> = { model: null, thinkingLevel: "off" as ThinkingLevel, availableThinkingLevels: [], queue: { steering: [], followUp: [] } };
	private statsCache: SessionStats = zeroStats();
	private nameValue: string | undefined;
	private readonly listeners = new Set<(e: SessionEvent) => void>();
	private readonly idleWaiters: (() => void)[] = [];
	private unframe: (() => void) | undefined;
	private readonly o: RemoteSessionOptions;
	private readonly hooks: SessionHooks | undefined;

	constructor(o: RemoteSessionOptions) {
		this.o = o;
		this.id = o.id;
		this.cwd = o.cwd;
		this.nameValue = o.name;
		this.hooks = o.init.hooks;
		const theirs = o.agent.capabilities;
		// What the other machine's agent offers, minus what cannot be forwarded: this chat's history is theirs to rewrite.
		this.capabilities = { ...theirs, compaction: "none", fork: false, treeNavigation: false, rewind: false, deleteMessage: false, liveToolListChange: false, systemPromptReplace: "none", contextBreakdown: false, nativeTools: [] };
	}

	get nativeId(): string {
		return this.remoteIdValue;
	}

	get isStreaming(): boolean {
		return this.streaming;
	}

	/** Opens the grant for this chat's folder, then starts or reopens the chat on the other machine. */
	async start(): Promise<void> {
		const { o } = this;
		const grant = await o.lender.open({ id: this.grantId(), cwd: o.cwd, reach: o.reach, guard: peerGuard(o.init.permission, () => this.cwd) });
		await o.link.ensure();
		this.unframe = o.link.onFrame((f) => this.onFrame(f));
		if (o.remoteId) {
			this.remoteIdValue = o.remoteId;
			o.link.subscribe(o.remoteId);
			await this.refresh();
			return;
		}
		const theirCwd = await this.theirFolder();
		const snap = await o.link.rpc("session.create", {
			cwd: theirCwd,
			runtime: o.agent.kind,
			...(agentParam(o.agent.id) ? { agent: agentParam(o.agent.id) as string } : {}),
			...(o.model ? { model: o.model } : {}),
			peer: { name: o.selfName, url: grant.url, token: grant.token },
		});
		this.remoteIdValue = snap.id;
		o.link.subscribe(snap.id);
		this.adopt(snap);
	}

	grantId(): string {
		return `peer-${this.id}`;
	}

	/** The folder on the other machine the chat is filed under: the one workspace its share gives us. */
	private async theirFolder(): Promise<string> {
		const spaces = await this.o.link.rpc("workspace.list", {});
		const first = spaces[0];
		if (!first) throw new AppError("deviceNoWorkspace");
		return first.path;
	}

	private adopt(snap: SessionSnapshot): void {
		this.messagesCache = snap.messages;
		this.state = { model: snap.model, thinkingLevel: snap.thinkingLevel, availableThinkingLevels: snap.availableThinkingLevels, queue: snap.queue };
		this.streaming = snap.isStreaming;
		if (snap.name) this.nameValue = snap.name;
	}

	private async refresh(): Promise<void> {
		const snap = await this.o.link.rpc("session.open", { sessionId: this.remoteIdValue });
		this.adopt(snap);
		this.statsCache = await this.o.link.rpc("session.stats", { sessionId: this.remoteIdValue }).catch(() => this.statsCache);
	}

	// ---------- events from the other machine ----------

	private emit(e: SessionEvent): void {
		this.hooks?.event?.(e);
		for (const l of this.listeners) {
			try {
				l(e);
			} catch {
				/* a listener must not break the stream */
			}
		}
	}

	private onFrame(f: ServerFrame): void {
		if (f.type === "event" && f.sessionId === this.remoteIdValue) return this.onEvent(f.event);
		if (f.type === "ui.request" && f.sessionId === this.remoteIdValue) void this.relayRequest(f.request);
	}

	private onEvent(e: SessionEvent): void {
		// Their permission mode is not this chat's: the mode shown and enforced here is this machine's.
		if (e.type === "permission_mode_changed") return;
		switch (e.type) {
			case "agent_start":
				this.streaming = true;
				break;
			case "queue_update":
				this.state = { ...this.state, queue: { steering: e.steering, followUp: e.followUp } };
				break;
			case "model_changed":
				this.state = { ...this.state, model: e.model };
				break;
			case "thinking_level_changed":
				this.state = { ...this.state, thinkingLevel: e.level };
				break;
			case "session_info_changed":
				if (e.name) this.nameValue = e.name;
				break;
			case "messages_reset":
				if (!e.offset) this.messagesCache = e.messages;
				break;
			default:
				break;
		}
		this.emit(e);
		if (e.type === "agent_settled") {
			this.streaming = false;
			void this.refresh().catch(() => undefined).finally(() => {
				this.hooks?.sessionsChanged?.();
				this.hooks?.settled?.();
			});
			for (const w of this.idleWaiters.splice(0)) w();
		}
	}

	/** A question the other machine's agent asks (plan approval, a leftover tool permission): this chat's user answers. */
	private async relayRequest(r: Extract<ServerFrame, { type: "ui.request" }>["request"]): Promise<void> {
		const { link } = this.o;
		const respond = (response: { value: string } | { confirmed: boolean } | { cancelled: true }): Promise<null> => link.rpc("ui.respond", { sessionId: this.remoteIdValue, requestId: r.id, response });
		try {
			if (r.method === "permission") {
				const value = await this.o.init.ui.askPermission(r);
				await respond(value === undefined ? { cancelled: true } : { value });
				return;
			}
			await respond({ cancelled: true });
		} catch {
			await respond({ cancelled: true }).catch(() => undefined);
		}
	}

	// ---------- RuntimeSession ----------

	ref(): SessionRef {
		return { runtime: this.o.agent.kind, id: this.id, nativeId: this.remoteIdValue, cwd: this.cwd, ...(this.nameValue ? { name: this.nameValue } : {}) };
	}

	async prompt(input: UserInput, delivery: PromptDelivery): Promise<PromptDisposition> {
		const text = input.context ? `${input.context}\n\n${input.text}` : input.text;
		const r = await this.o.link.rpc("chat.prompt", { sessionId: this.remoteIdValue, text, ...(input.images?.length ? { images: input.images } : {}), ...(delivery === "send" ? {} : { delivery }) });
		return r.disposition;
	}

	async abort(): Promise<void> {
		await this.o.link.rpc("chat.abort", { sessionId: this.remoteIdValue }).catch(() => undefined);
	}

	waitForIdle(): Promise<void> {
		return this.streaming ? new Promise<void>((resolve) => this.idleWaiters.push(resolve)) : Promise.resolve();
	}

	async run(input: UserInput): Promise<void> {
		await this.prompt(input, "send");
		await this.waitForIdle();
	}

	lastReply(): string {
		for (let i = this.messagesCache.length - 1; i >= 0; i--) {
			const m = this.messagesCache[i];
			if (m?.role !== "assistant") continue;
			return m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
		}
		return "";
	}

	async setModel(model: ModelRef): Promise<void> {
		await this.o.link.rpc("model.set", { sessionId: this.remoteIdValue, model });
		this.state = { ...this.state, model };
	}

	async setThinking(level: ThinkingLevel): Promise<void> {
		// Best effort: a share below the operate level may not change it, and the host also sets the starting level when a chat is created.
		await this.o.link.rpc("thinking.set", { sessionId: this.remoteIdValue, level }).catch(() => undefined);
	}

	async setPermissionMode(_mode: PermissionMode): Promise<void> {
		// The gate of this chat decides every call of the agent's, here; nothing to tell the other machine.
	}

	setName(name: string): void {
		this.nameValue = name;
		void this.o.link.rpc("session.rename", { sessionId: this.remoteIdValue, name }).catch(() => undefined);
	}

	async refreshTools(): Promise<void> {}

	messages(): ChatMessage[] {
		return this.messagesCache;
	}

	snapshotState(): RuntimeSnapshot {
		return { id: this.id, name: this.nameValue, cwd: this.cwd, messages: this.messagesCache, model: this.state.model, thinkingLevel: this.state.thinkingLevel, availableThinkingLevels: this.state.availableThinkingLevels, isStreaming: this.streaming, queue: this.state.queue } as RuntimeSnapshot;
	}

	commands(): CommandInfo[] {
		return [];
	}

	tools(): ToolInfo[] {
		return [];
	}

	usage(): SessionStats {
		return this.statsCache;
	}

	unqueue(kind: "steer" | "followUp", index: number, text: string): UserInput {
		void kind;
		void index;
		return { text };
	}

	subscribe(listener: (event: SessionEvent) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	async dispose(): Promise<void> {
		this.unframe?.();
		this.o.link.unsubscribe(this.remoteIdValue);
		this.listeners.clear();
	}
}

export type { MessageRef };
