// AcpSession: one agent process speaking the Agent Client Protocol over stdio, behind the runtime-neutral
// RuntimeSession. Bambao tools reach the agent as an MCP server (the tool bus, over HTTP or a stdio bridge),
// permission requests go through the single PermissionGate, and the agent is kept in its own "ask" mode so that the
// gate decides by Bambao's permission mode (docs/agent-runtime.md §4, §6, §12.6).
import { userMcpServers } from "../user-mcp.ts";
import type { ModePolicy, PluginTool, PluginToolContext } from "@bambao/plugin-sdk";
import { AppError, type ChatMessage, type CommandInfo, type GatewayFormat, type LaunchPolicyKey, type ModelRef, type PermissionMode, type PromptDisposition, type SessionEvent, type SessionStats, type ThinkingLevel, THINKING_LEVELS, type ToolInfo, gatewayAs, pickGatewayFormat } from "@bambao/protocol";
import type { PermissionGate } from "../../permission-gate.ts";
import { applyPermissionPrompt } from "../../permission-gate.ts";
import type { BusSession } from "../bus/tool-bus.ts";
import { subagentBusTool } from "../bus/subagent-tool.ts";
import { buildHandoff, handoffBlock } from "../handoff.ts";
import { withLoopbackNoProxy } from "../loopback-env.ts";
import type { RelayGrant } from "../relay/gateway-relay.ts";
import type { LaunchPolicy } from "../launch-policy.ts";
import type { PolicyApplyResult } from "../policy-coordinator.ts";
import { ABORTED, type CompactionReason, type CompactionTarget, assistantText, overThreshold, runCompaction } from "./acp-compaction.ts";
import { type CompactionSettings, NO_COMPACTION, classifyPolicyKeys, compactionSettingsOf, modeContextBlock, needsRestart, systemPromptParam, systemPromptSupport } from "./acp-policy.ts";
import type { GatewayChoice, PromptDelivery, RuntimeCapabilities, RuntimeServices, RuntimeSession, RuntimeSnapshot, SessionHooks, SessionInit, SessionRef, UserInput } from "../types.ts";
import { readAcpMirror, writeAcpMirror } from "./acp-mirror.ts";
import { ACP_CAPABILITIES, ACP_DEFAULT_MODEL, ACP_PROVIDER, type AcpAgentSpec, type AcpSessionOptions, MCP_NAME, PROTOCOL_VERSION } from "./acp-session-types.ts";
import { AcpConnection, AcpError, resolveAcpCommand } from "./acp-connection.ts";
import { acpGatewayAdapter } from "./acp-gateway.ts";
import { AcpMapper, CONTEXT_TAG, canonicalAcpTool } from "./acp-mapper.ts";
import { mcpBridgeScript } from "./mcp-bridge.ts";
import { windowMemory } from "../context-windows.ts";

export { acpMirrorPath, deleteAcpMirror } from "./acp-mirror.ts";
export { ACP_CAPABILITIES, ACP_DEFAULT_MODEL, ACP_PROVIDER, type AcpAgentSpec, type AcpSessionOptions } from "./acp-session-types.ts";

const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class AcpSession implements RuntimeSession {
	readonly id: string;
	readonly cwd: string;
	private nativeSessionId: string;
	private readonly services: RuntimeServices;
	private readonly gate: PermissionGate;
	private readonly hooks: SessionHooks | undefined;
	private readonly initOpts: SessionInit;
	private readonly spec: AcpAgentSpec;
	private readonly mapper: AcpMapper;
	private readonly listeners = new Set<(e: SessionEvent) => void>();
	private readonly opts: AcpSessionOptions;
	private conn: AcpConnection | undefined;
	private agentCaps: Record<string, any> = {};
	private busSession: BusSession | undefined;
	private grant: RelayGrant | undefined;
	private busTools: PluginTool[] = [];
	private model: ModelRef;
	private name: string | undefined;
	private gatewayChoice: GatewayChoice | undefined;
	private queue: UserInput[] = [];
	private idleWaiters: (() => void)[] = [];
	private readonly cancelWaiters = new Set<() => void>();
	private abortRequested = false;
	private pendingError: string | undefined;
	private closed = false;
	private rerouting = false;
	private starting: Promise<void> | undefined;
	/** The static context goes with the first prompt a process sees. */
	private staticSent = false;
	/** Earlier transcript for an agent that could not reload its own session. */
	private handoff: string | undefined;
	private saveTimer: ReturnType<typeof setTimeout> | undefined;
	/** A session was opened by an earlier process of this object: its messages are current, not the saved ones. */
	private opened = false;
	/** Launch policy parts ACP uses (read at every process start, updated by `applyPolicy`). */
	private compactSettings: CompactionSettings = NO_COMPACTION;
	private mode: ModePolicy | null = null;
	/** A policy change waits for the next prompt to restart the process and reopen the session. */
	private restartPending = false;
	/** The process restart in flight, shared by every caller that needs it finished. */
	private restarting: Promise<void> | undefined;
	/** A compaction runs: prompts queue, the session is not idle. */
	private compacting = false;
	/** Context size at which threshold compaction last failed: no automatic retry until the context grows past it. */
	private compactFailedAt: number | undefined;
	/** Turns being started (waiting for the process or the context): prompts arriving meanwhile queue. */
	private launching = 0;

	constructor(opts: AcpSessionOptions) {
		this.opts = opts;
		this.id = opts.id;
		this.cwd = opts.cwd;
		this.services = opts.services;
		this.initOpts = opts.init;
		this.gate = opts.init.permission;
		this.hooks = opts.init.hooks;
		this.spec = opts.spec;
		this.model = opts.model;
		this.name = opts.name;
		this.gatewayChoice = opts.init.gateway;
		this.nativeSessionId = opts.sessionId ?? "";
		this.mapper = new AcpMapper({ provider: opts.model.provider, model: () => this.model.id, emit: (e) => this.emit(e), busTools: () => this.busTools.map((t) => t.name) });
		this.mapper.setMessages(opts.history ?? []);
	}

	get nativeId(): string {
		return this.nativeSessionId;
	}

	/** Compaction is offered once the agent reports its context usage; override once it takes a replacing system prompt. */
	get capabilities(): RuntimeCapabilities {
		return { ...ACP_CAPABILITIES, compaction: this.mapper.usageReported ? "manual+auto" : "none", systemPromptReplace: systemPromptSupport(this.agentCaps) === "override" ? "restart" : "none" };
	}

	get isStreaming(): boolean {
		return this.mapper.running;
	}

	ref(): SessionRef {
		return { runtime: "acp", id: this.id, nativeId: this.nativeSessionId };
	}

	private emit(e: SessionEvent): void {
		this.hooks?.event?.(e);
		for (const l of this.listeners) {
			try {
				l(e);
			} catch {
				/* a listener must not break the stream */
			}
		}
		if (e.type === "agent_start") this.hooks?.sessionsChanged?.();
		if (e.type === "agent_settled") {
			this.scheduleSave();
			if (this.idle()) this.wakeIdle();
			this.hooks?.settled?.();
			this.hooks?.sessionsChanged?.();
		}
	}

	// ---------- transcript mirror ----------

	private scheduleSave(): void {
		clearTimeout(this.saveTimer);
		this.saveTimer = setTimeout(() => void this.save(), 300);
	}

	private async save(): Promise<void> {
		clearTimeout(this.saveTimer);
		this.saveTimer = undefined;
		try {
			await writeAcpMirror(this.services.dataDir, this.id, { agent: this.spec.id, nativeId: this.nativeSessionId, messages: this.mapper.messages });
		} catch (err) {
			this.services.log.warn(`[acp ${this.id}] could not save the transcript: ${errText(err)}`);
		}
	}

	private loadMirror(): Promise<ChatMessage[] | undefined> {
		return readAcpMirror(this.services.dataDir, this.id);
	}

	// ---------- context ----------

	private async externalTools(): Promise<PluginTool[]> {
		const subagents = subagentBusTool(this.initOpts.subagents, this, undefined);
		return [...(await this.services.plugins.externalView()).tools.map((t) => t.tool), ...(subagents ? [subagents] : []), this.gate.planExitTool()];
	}

	private async staticContext(): Promise<string> {
		const ctx = await this.services.plugins.collectContextExternal({ prompt: "", cwd: this.cwd, sessionId: this.id, runtime: "acp", permissionMode: this.gate.mode });
		const parts: string[] = [];
		for (const [key, value] of Object.entries(ctx.static.sections)) parts.push(`# ${key}\n${value}`);
		if (ctx.static.guidelines.length) parts.push(`# Guidelines\n${ctx.static.guidelines.map((g) => `- ${g}`).join("\n")}`);
		return parts.join("\n\n");
	}

	private async turnContext(prompt: string): Promise<string> {
		const ctx = await this.services.plugins.collectContextExternal({ prompt, cwd: this.cwd, sessionId: this.id, runtime: "acp", permissionMode: this.gate.mode });
		const draft = { systemPromptOptions: { promptGuidelines: [] as string[], sections: {} as Record<string, string> } };
		applyPermissionPrompt(draft, this.gate.mode, this.gate.unattended);
		return [...ctx.turn, ...Object.values(draft.systemPromptOptions.sections)].filter(Boolean).join("\n\n");
	}

	// ---------- start ----------

	/** The gateway route of this session: which gateway, which protocol, and how the agent is pointed at it. */
	private route(choice: GatewayChoice | undefined): { gatewayId: string; format: GatewayFormat; model: string; adapter: NonNullable<ReturnType<typeof acpGatewayAdapter>> } | undefined {
		if (choice?.mode !== "bambao") return undefined;
		const adapter = acpGatewayAdapter(this.spec.command);
		if (!adapter) throw new Error(`${this.spec.name} cannot use a Bambao gateway; pick one of its own models`);
		const gateway = this.services.gateway(choice.gatewayId);
		if (!gateway) throw new AppError("gatewayNotFound", { id: choice.gatewayId } as never);
		const format = pickGatewayFormat(gateway, adapter.formats);
		if (!format) throw new Error(`${gateway.name} does not offer a protocol ${this.spec.name} can use (${adapter.formats.join(", ")})`);
		return { gatewayId: choice.gatewayId, format, model: choice.model.id, adapter };
	}

	/** Starts the process and opens (or reloads) the agent's session. Called by the runtime before the session is handed out. */
	start(): Promise<void> {
		this.starting ??= this.doStart().finally(() => {
			this.starting = undefined;
		});
		return this.starting;
	}

	private async doStart(): Promise<void> {
		const { services } = this;
		const route = this.route(this.gatewayChoice);
		await this.readPolicy();
		this.busTools = await this.externalTools();
		this.busSession?.close();
		this.busSession = services.bus.open({
			sessionId: this.id,
			cwd: () => this.cwd,
			ui: this.toolUi(),
			hasUI: () => !this.gate.unattended,
			tools: () => this.externalTools(),
			beforeCall: async (call) => {
				const verdict = await this.gate.evaluate({ toolName: call.name, input: asObject(call.args), readOnly: this.busTools.find((t) => t.name === call.name)?.annotations?.readOnlyHint === true, cwd: this.cwd });
				return verdict ? { allow: false, reason: verdict.reason } : { allow: true };
			},
			onEvent: (e) => this.mapper.bus(e),
		});
		this.grant?.revoke();
		this.grant = undefined;
		let extraEnv: Record<string, string> = {};
		let extraArgs: string[] = [];
		if (route) {
			const { gatewayId, format } = route;
			this.grant = services.relay.grant(this.id, gatewayId, () => {
				const g = services.gateway(gatewayId);
				return g && gatewayAs(g, format);
			});
			({ env: extraEnv, args: extraArgs } = route.adapter.launch({ baseUrl: this.grant.baseUrl, token: this.grant.token, model: route.model, format }));
		}

		const env = withLoopbackNoProxy({ ...this.spec.env, ...extraEnv });
		const launch = resolveAcpCommand(this.spec.command, [...this.spec.args, ...extraArgs], env as NodeJS.ProcessEnv);
		const conn = new AcpConnection({
			launch,
			cwd: this.cwd,
			env,
			onNotification: (method, params) => this.onNotification(method, params),
			onRequest: (method, params) => this.onRequest(method, params),
			onExit: (code, stderr) => this.onExit(conn, code, stderr),
			onLog: (line) => services.log.info(`[acp ${this.spec.id} ${this.id}] ${line.slice(0, 500)}`),
		});
		this.conn = conn;
		this.staticSent = false;
		try {
			conn.start();
			const init = await conn.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "bambao", title: "Bambao", version: "1" } }, 90_000);
			this.agentCaps = asObject(init?.agentCapabilities);
			await this.openSession(await this.mcpServers());
		} catch (err) {
			this.conn = undefined;
			await conn.close();
			throw new Error(`${this.spec.name}: ${authHint(err)}`);
		}
	}

	/** The tool bus, as the agent can reach it: over HTTP when it supports that, else through the stdio bridge. */
	private async mcpServers(): Promise<unknown[]> {
		const bus = this.busSession!;
		const pairs = (r: Record<string, string>) => Object.entries(r).map(([name, value]) => ({ name, value }));
		const canHttp = Boolean(asObject(this.agentCaps.mcpCapabilities).http);
		// The servers from Settings -> MCP ride along (remote ones only when the agent can speak HTTP MCP).
		const own: unknown[] = (await userMcpServers(this.services.plugins, [MCP_NAME])).flatMap((s): unknown[] =>
			s.type === "http" ? (canHttp ? [{ type: "http", name: s.name, url: s.url, headers: pairs(s.headers) }] : []) : [{ name: s.name, command: s.command, args: s.args, env: pairs(s.env) }],
		);
		if (canHttp) {
			return [{ type: "http", name: MCP_NAME, url: bus.url, headers: [{ name: "Authorization", value: `Bearer ${bus.token}` }] }, ...own];
		}
		const script = await mcpBridgeScript(this.services.dataDir);
		return [{ name: MCP_NAME, command: process.execPath, args: [script], env: [{ name: "BAMBAO_MCP_URL", value: bus.url }, { name: "BAMBAO_MCP_TOKEN", value: bus.token }] }, ...own];
	}

	private async openSession(mcpServers: unknown[]): Promise<void> {
		const conn = this.conn!;
		let result: any;
		if (this.nativeSessionId) {
			// What the user saw last time (it includes any history carried over from another agent).
			const mirror = this.opened ? undefined : await this.loadMirror();
			const shown = mirror?.length ? mirror : this.mapper.messages.length ? [...this.mapper.messages] : undefined;
			let loaded = false;
			if (this.agentCaps.loadSession) {
				// The agent replays the conversation as updates: rebuild it silently, show the mirror when there is one.
				this.mapper.silent = true;
				this.mapper.setMessages([]);
				try {
					result = await conn.request("session/load", { sessionId: this.nativeSessionId, ...this.sessionParams(mcpServers) }, 120_000);
					loaded = true;
				} catch (err) {
					this.services.log.warn(`[acp ${this.id}] session/load failed, starting a new session: ${errText(err)}`);
				} finally {
					if (this.mapper.running) this.mapper.finish(false);
					this.mapper.silent = false;
				}
				const replayed = [...this.mapper.messages];
				this.mapper.setMessages(shown?.length ? shown : replayed);
			} else if (shown) {
				this.mapper.setMessages(shown);
			}
			if (!loaded) {
				// The agent does not know the conversation any more: hand the transcript over as hidden context.
				const handoff = buildHandoff(this.mapper.messages, this.spec.name);
				if (handoff) this.handoff = handoff;
				result = await conn.request("session/new", this.sessionParams(mcpServers), 120_000);
				this.nativeSessionId = String(result?.sessionId ?? "");
			}
		} else {
			result = await conn.request("session/new", this.sessionParams(mcpServers), 120_000);
			this.nativeSessionId = String(result?.sessionId ?? "");
		}
		if (!this.nativeSessionId) throw new Error("the agent did not return a session id");
		this.opened = true;
		await this.adoptSession(asObject(result));
	}

	/** `session/new` and `session/load` fields; the mode goes as `systemPrompt` when the agent advertises it. */
	private sessionParams(mcpServers: unknown[]): Record<string, unknown> {
		const systemPrompt = systemPromptParam(this.mode, systemPromptSupport(this.agentCaps));
		return { cwd: this.cwd, mcpServers, ...(systemPrompt ? { systemPrompt } : {}) };
	}

	/** Reads the launch policy for this process; a failing policy keeps the last one. */
	private async readPolicy(): Promise<void> {
		const policy = await this.initOpts.policy?.(this.id).catch((err) => {
			this.services.log.warn(`[acp ${this.id}] launch policy: ${errText(err)}`);
			return undefined;
		});
		if (policy) this.takePolicy(policy);
	}

	private takePolicy(policy: LaunchPolicy): void {
		this.compactSettings = compactionSettingsOf(policy);
		this.mode = policy.mode;
	}

	/** Models and modes the agent announced for the session: report the models, keep the agent asking before it acts. */
	private async adoptSession(result: Record<string, any>): Promise<void> {
		this.adoptThoughtOption(result.configOptions);
		const models = asObject(result.models);
		const available: any[] = Array.isArray(models.availableModels) ? models.availableModels : [];
		if (available.length) {
			this.opts.onModels?.(available.filter((m) => m?.modelId).map((m) => ({ id: String(m.modelId), name: String(m.name ?? m.modelId), ...(typeof m?._meta?.contextLimit === "number" ? { contextWindow: m._meta.contextLimit } : {}) })));
		}
		const modes = asObject(result.modes);
		const modeIds: string[] = (Array.isArray(modes.availableModes) ? modes.availableModes : []).map((m: any) => String(m?.id ?? ""));
		// Bambao's gate decides; the agent must ask for everything, which is what its "default" mode does.
		if (modeIds.includes("default") && modes.currentModeId !== "default") {
			await this.conn!.request("session/set_mode", { sessionId: this.nativeSessionId, modeId: "default" }, 30_000).catch((err) => this.services.log.warn(`[acp ${this.id}] set_mode: ${errText(err)}`));
		}
		if (this.model.provider === ACP_PROVIDER && this.model.id !== ACP_DEFAULT_MODEL && models.currentModelId !== this.model.id) await this.applyModel(this.model.id).catch((err) => this.services.log.warn(`[acp ${this.id}] set_model: ${errText(err)}`));
	}

	/** The agent's reasoning-effort config option (ACP `thought_level` category), when it announces one. */
	private thoughtOption: { id: string; values: Map<ThinkingLevel, string> } | undefined;
	private thinking: ThinkingLevel = "off";

	private adoptThoughtOption(raw: unknown): void {
		this.thoughtOption = undefined;
		for (const o of Array.isArray(raw) ? raw : []) {
			const opt = asObject(o);
			if (opt.category !== "thought_level" || !opt.id || !Array.isArray(opt.options)) continue;
			const values = new Map<ThinkingLevel, string>();
			for (const v of opt.options) {
				const value = String(asObject(v).value ?? "");
				const level = THINKING_LEVELS.find((l) => l === value.toLowerCase());
				if (level) values.set(level, value);
			}
			if (!values.size) continue;
			this.thoughtOption = { id: String(opt.id), values };
			const current = THINKING_LEVELS.find((l) => l === String(opt.currentValue ?? "").toLowerCase());
			if (current) this.thinking = current;
			return;
		}
	}

	private async applyModel(modelId: string): Promise<void> {
		const conn = this.conn;
		if (!conn) return;
		let res: any;
		try {
			res = await conn.request("session/set_model", { sessionId: this.nativeSessionId, modelId }, 30_000);
		} catch (err) {
			if (!(err instanceof AcpError) || err.code !== -32601) throw err;
			res = await conn.request("session/set_config_option", { sessionId: this.nativeSessionId, configId: "model", value: modelId }, 30_000);
		}
		// The thinking levels on offer can depend on the model: take the agent's fresh list when it sends one.
		if (Array.isArray(res?.configOptions)) {
			this.adoptThoughtOption(res.configOptions);
			this.emit({ type: "thinking_level_changed", level: this.thinking });
		}
	}

	private toolUi(): PluginToolContext["ui"] {
		const ui = this.initOpts.ui.context();
		return {
			confirm: (title, message, o) => ui.confirm(title, message, o),
			select: (title, options, o) => ui.select(title, options, o),
			input: (title, placeholder, o) => ui.input(title, placeholder, o),
			notify: (message, level) => ui.notify(message, level),
		};
	}

	// ---------- agent -> client ----------

	private onNotification(method: string, params: any): void {
		if (method !== "session/update") return;
		if (params?.sessionId && this.nativeSessionId && params.sessionId !== this.nativeSessionId) return;
		const hadUsage = this.mapper.usageReported;
		this.mapper.update(params?.update);
		// The first usage report turns compaction on; clients only read capabilities from snapshots, so say so once.
		if (!hadUsage && this.mapper.usageReported) this.emit({ type: "capabilities_changed", capabilities: this.capabilities });
	}

	private async onRequest(method: string, params: any): Promise<unknown> {
		switch (method) {
			case "session/request_permission":
				return this.onPermission(params);
			default:
				// File system and terminal access were not offered in `initialize`.
				throw new AcpError(-32601, `Method not found: ${method}`);
		}
	}

	private async onPermission(p: any): Promise<unknown> {
		const options: any[] = Array.isArray(p?.options) ? p.options : [];
		const pick = (...kinds: string[]) => kinds.map((k) => options.find((o) => o?.kind === k)).find(Boolean);
		const select = (o: any) => (o?.optionId !== undefined ? { outcome: { outcome: "selected", optionId: o.optionId } } : { outcome: { outcome: "cancelled" } });
		const allow = pick("allow_once", "allow_always");
		const reject = pick("reject_once", "reject_always");
		const call = this.mapper.merge(asObject(p?.toolCall));
		if (!call) return select(reject);
		// Our own tools are checked by the tool bus when they run: asking here as well would ask twice.
		if (this.mapper.isBusCall(call.toolCallId)) return select(allow);
		this.mapper.reveal(call.toolCallId);
		const { name, args } = canonicalAcpTool(call);
		const readOnly = call.kind === "read" || call.kind === "search" || call.kind === "think";
		let cancel: () => void = () => {};
		const cancelled = new Promise<"cancelled">((resolve) => {
			cancel = () => resolve("cancelled");
			this.cancelWaiters.add(cancel);
		});
		try {
			const verdict = await Promise.race([this.gate.evaluate({ toolName: name, input: args, readOnly, cwd: this.cwd }), cancelled]);
			if (verdict === "cancelled") return { outcome: { outcome: "cancelled" } };
			return verdict ? select(reject) : select(allow);
		} catch (err) {
			this.services.log.warn(`[acp ${this.id}] permission check failed: ${errText(err)}`);
			return select(reject);
		} finally {
			this.cancelWaiters.delete(cancel);
		}
	}

	private onExit(conn: AcpConnection, code: number | null, stderr: string): void {
		if (this.conn !== conn) return;
		this.conn = undefined;
		if (this.closed || this.rerouting) return;
		const tail = stderr.trim().split(/\r?\n/).slice(-2).join(" ");
		const message = `${this.spec.name} exited (${code})${tail ? `: ${tail}` : ""}`;
		this.services.log.warn(`[acp ${this.id}] ${message}`);
		this.pendingError = message;
		if (this.mapper.running) this.mapper.finish(this.abortRequested, message);
	}

	// ---------- RuntimeSession ----------

	private async ensureConnection(): Promise<AcpConnection> {
		if (this.starting) await this.starting;
		if (this.conn?.running) return this.conn;
		// The process died (crash, killed): start a fresh one and reload the same session.
		await this.start();
		return this.conn!;
	}

	private emitQueue(): void {
		this.emit({ type: "queue_update", steering: [], followUp: this.queue.map((q) => q.text) });
	}

	async prompt(input: UserInput, _delivery: PromptDelivery): Promise<PromptDisposition> {
		if (this.closed) throw new AppError("sessionNotFound", { id: this.id });
		if (this.busy()) {
			// ACP has no way to add to a running turn: send it when this one ends.
			this.queue.push(input);
			this.emitQueue();
			return "queued";
		}
		this.launching += 1;
		try {
			await this.begin(await this.turnConnection(), input);
		} finally {
			this.launching -= 1;
			// Prompts that queued behind one that failed to start go now.
			if (!this.busy()) this.sendQueued();
		}
		return "started";
	}

	/** A turn runs, is being started, or a compaction runs: a new prompt queues. */
	private busy(): boolean {
		return this.mapper.running || this.compacting || this.launching > 0;
	}

	/** The connection a new turn uses: a pending policy restart (or the one in flight) finishes first. */
	private async turnConnection(): Promise<AcpConnection> {
		for (;;) {
			if (this.restarting) {
				await this.restarting;
				continue;
			}
			if (!this.restartPending) break;
			await this.restartProcess();
		}
		return this.ensureConnection();
	}

	/** Shows the user's message and sends the turn; the turn's end settles the run (and sends what was queued). */
	private async begin(conn: AcpConnection, input: UserInput): Promise<void> {
		const hidden: string[] = [];
		if (input.context) hidden.push(input.context);
		if (this.handoff) {
			hidden.push(handoffBlock(this.handoff));
			this.handoff = undefined;
		}
		if (!this.staticSent) {
			const s = await this.staticContext().catch(() => "");
			if (s) hidden.push(s);
			// Without `systemPrompt` support the mode goes beside the first prompt of each session.
			const mode = systemPromptSupport(this.agentCaps) === "none" ? modeContextBlock(this.mode) : "";
			if (mode) hidden.push(mode);
		}
		const turn = await this.turnContext(input.text).catch(() => "");
		if (turn) hidden.push(turn);
		const blocks: any[] = [];
		if (hidden.length) blocks.push({ type: "text", text: `<${CONTEXT_TAG}>\n${hidden.join("\n\n")}\n</${CONTEXT_TAG}>\n\n` });
		if (input.text) blocks.push({ type: "text", text: input.text });
		const images = input.images ?? [];
		if (images.length) {
			if (asObject(this.agentCaps.promptCapabilities).image) for (const img of images) blocks.push({ type: "image", mimeType: img.mimeType, data: img.data });
			else blocks.push({ type: "text", text: `[${images.length} image(s) attached, but ${this.spec.name} does not accept images]` });
		}
		this.staticSent = true;
		this.pendingError = undefined;
		this.abortRequested = false;
		this.mapper.user(images.length ? [...(input.text ? [{ type: "text", text: input.text }] : []), ...images] : input.text);
		void conn.request("session/prompt", { sessionId: this.nativeSessionId, prompt: blocks }).then(
			(res: any) => {
				const stop = String(res?.stopReason ?? "end_turn");
				const error = stop === "refusal" ? `${this.spec.name} refused to continue` : stop === "max_tokens" ? `${this.spec.name} stopped: the reply hit the token limit` : stop === "max_turn_requests" ? `${this.spec.name} stopped: too many model requests in one turn` : undefined;
				this.settle(this.abortRequested || stop === "cancelled", error);
			},
			(err) => this.settle(this.abortRequested, errText(err)),
		);
	}

	private settle(aborted: boolean, error?: string): void {
		if (!this.mapper.running) return;
		if (error && !aborted) this.pendingError = error;
		this.abortRequested = false;
		// Decided before the run ends, so the session does not look idle between the turn and its compaction.
		const compact = !aborted && !error && !this.compactionBackedOff() && overThreshold(this.compactSettings, this.mapper.contextTokens, this.mapper.contextWindow);
		if (compact) this.compacting = true;
		this.mapper.finish(aborted, error);
		if (compact) {
			void this.compactNow("threshold");
			return;
		}
		this.sendQueued();
	}

	/**
	 * A threshold compaction failed at this context size: retrying after every turn would only fail again. Automatic
	 * compaction waits until the context is smaller than that again, or a compaction succeeds or is asked for.
	 */
	private compactionBackedOff(): boolean {
		return this.compactFailedAt !== undefined && this.mapper.contextTokens >= this.compactFailedAt;
	}

	private idle(): boolean {
		return !this.busy() && !this.queue.length;
	}

	private wakeIdle(): void {
		for (const w of this.idleWaiters.splice(0)) w();
	}

	/** Sends the first queued prompt, if any. */
	private sendQueued(): void {
		const next = this.queue.shift();
		if (!next) return;
		this.emitQueue();
		this.launching += 1;
		void this.turnConnection()
			.then((conn) => this.begin(conn, next))
			.then(
				() => {
					this.launching -= 1;
				},
				(err) => {
					this.launching -= 1;
					this.services.log.warn(`[acp ${this.id}] queued prompt failed: ${errText(err)}`);
					this.pendingError = errText(err);
					this.queue = [];
					this.emitQueue();
					this.wakeIdle();
				},
			);
	}

	async abort(): Promise<void> {
		if (!this.mapper.running) return;
		this.abortRequested = true;
		if (this.queue.length) {
			this.queue = [];
			this.emitQueue();
		}
		for (const cancel of [...this.cancelWaiters]) cancel();
		this.conn?.notify("session/cancel", { sessionId: this.nativeSessionId });
	}

	waitForIdle(): Promise<void> {
		if (this.idle()) return Promise.resolve();
		return new Promise((resolve) => this.idleWaiters.push(resolve));
	}

	async run(input: UserInput): Promise<void> {
		this.pendingError = undefined;
		await this.prompt(input, "send");
		await this.waitForIdle();
		if (this.pendingError) throw new Error(this.pendingError);
	}

	lastReply(): string {
		return this.mapper.lastReply();
	}

	async setModel(model: ModelRef): Promise<void> {
		const next: GatewayChoice = model.provider === ACP_PROVIDER ? { mode: "native" } : { mode: "bambao", gatewayId: model.provider, model };
		const current = this.gatewayChoice;
		const changed = (current?.mode ?? "native") !== next.mode || next.mode === "bambao";
		if (changed && this.mapper.running) throw new AppError("waitForReply");
		const before = { model: this.model, choice: this.gatewayChoice };
		this.model = model;
		this.gatewayChoice = next;
		if (changed) {
			// Another endpoint means another process: replace it, reloading the same session.
			try {
				await this.restartProcess();
			} catch (err) {
				this.model = before.model;
				this.gatewayChoice = before.choice;
				throw err;
			}
		} else if (model.id !== ACP_DEFAULT_MODEL) {
			await this.applyModel(model.id);
		}
		this.emit({ type: "model_changed", model });
	}

	/**
	 * Stops the process and starts a new one that reloads the same session (`session/load`, else a new session with the
	 * transcript as hidden context). One restart runs at a time; a policy applied while it runs stays pending.
	 */
	private async restartProcess(): Promise<void> {
		while (this.restarting) await this.restarting.catch(() => undefined);
		const run = this.replaceProcess().finally(() => {
			this.restarting = undefined;
		});
		this.restarting = run;
		return run;
	}

	private async replaceProcess(): Promise<void> {
		this.restartPending = false;
		this.rerouting = true;
		try {
			this.busSession?.close();
			this.grant?.revoke();
			this.grant = undefined;
			const old = this.conn;
			this.conn = undefined;
			await old?.close();
			await this.start();
		} finally {
			this.rerouting = false;
		}
	}

	// ---------- launch policy and compaction ----------

	applyPolicy(next: LaunchPolicy, changed: LaunchPolicyKey[]): PolicyApplyResult {
		const support = systemPromptSupport(this.agentCaps);
		this.takePolicy(next);
		if (needsRestart(changed, support)) this.restartPending = true;
		// A mode carried as hidden context goes again with the next prompt.
		else if (changed.includes("mode")) this.staticSent = false;
		return classifyPolicyKeys(changed);
	}

	setAutoCompaction(enabled: boolean): void {
		this.compactSettings = { ...this.compactSettings, autoCompaction: enabled };
	}

	/** Never rejects: the outcome reaches the UI as `compaction_end`. */
	async compact(instructions?: string): Promise<void> {
		// One already runs (the user's or the threshold's): its own start and end events report it.
		if (this.compacting) return;
		if (this.busy()) {
			this.emit({ type: "compaction_start", reason: "manual" });
			this.emit({ type: "compaction_end", reason: "manual", aborted: false, errorMessage: "Compaction failed: wait for the reply to finish" });
			return;
		}
		this.compacting = true;
		await this.compactNow("manual", instructions);
	}

	/** Runs with `compacting` already set; afterwards sends what was queued or reports the session idle. */
	private async compactNow(reason: CompactionReason, instructions?: string): Promise<void> {
		// Asking for one lifts the automatic back-off; a failed automatic one sets it at the size that triggered it.
		if (reason === "manual") this.compactFailedAt = undefined;
		const tokens = this.mapper.contextTokens;
		try {
			if (await runCompaction(this.compactionTarget(), reason, instructions)) {
				this.compactFailedAt = undefined;
				this.hooks?.contextReplaced?.();
				this.scheduleSave();
			} else if (reason === "threshold") {
				this.compactFailedAt = tokens;
			}
		} finally {
			this.compacting = false;
			if (this.queue.length) this.sendQueued();
			else if (this.idle()) this.wakeIdle();
		}
	}

	private compactionTarget(): CompactionTarget {
		return {
			agentName: this.spec.name,
			summarize: (prompt) => this.summarizeHidden(prompt),
			startFresh: (handoff) => this.startFresh(handoff),
			messages: () => [...this.mapper.messages],
			replaceMessages: (messages) => this.mapper.setMessages(messages),
			contextTokens: () => this.mapper.contextTokens,
			emit: (e) => this.emit(e),
		};
	}

	/** A turn the user does not see: the mapper runs silently and the transcript is put back afterwards. */
	private async summarizeHidden(prompt: string): Promise<string> {
		const conn = await this.turnConnection();
		const before = [...this.mapper.messages];
		this.abortRequested = false;
		this.mapper.silent = true;
		this.mapper.user(prompt);
		try {
			const res: any = await conn.request("session/prompt", { sessionId: this.nativeSessionId, prompt: [{ type: "text", text: prompt }] });
			if (this.abortRequested || res?.stopReason === "cancelled") throw new Error(ABORTED);
			if (this.mapper.running) this.mapper.finish(false);
			return assistantText(this.mapper.messages.slice(before.length));
		} finally {
			if (this.mapper.running) this.mapper.finish(true);
			this.mapper.silent = false;
			this.abortRequested = false;
			this.mapper.setMessages(before);
		}
	}

	/** A new agent session in the same process; its first prompt carries `handoff`. */
	private async startFresh(handoff: string): Promise<void> {
		const conn = await this.ensureConnection();
		const result = await conn.request("session/new", this.sessionParams(await this.mcpServers()), 120_000);
		const sessionId = String(result?.sessionId ?? "");
		if (!sessionId) throw new Error("the agent did not return a session id");
		this.nativeSessionId = sessionId;
		this.handoff = handoff;
		this.staticSent = false;
		this.mapper.contextTokens = 0;
		await this.adoptSession(asObject(result));
	}

	async setThinking(level: ThinkingLevel): Promise<void> {
		const opt = this.thoughtOption;
		const value = opt?.values.get(level);
		if (opt && value && this.conn) {
			const res: any = await this.conn.request("session/set_config_option", { sessionId: this.nativeSessionId, configId: opt.id, value }, 30_000);
			this.thinking = level;
			if (Array.isArray(res?.configOptions)) this.adoptThoughtOption(res.configOptions);
		}
		this.emit({ type: "thinking_level_changed", level: this.thinking });
	}
	async setPermissionMode(mode: PermissionMode): Promise<void> {
		this.gate.setMode(mode);
	}
	setName(name: string): void {
		this.name = name;
		this.emit({ type: "session_info_changed", name });
		this.hooks?.sessionsChanged?.();
	}
	async refreshTools(): Promise<void> {
		// The agent lists the bus' tools again on its next `tools/list`; the names here recognise its calls.
		this.busTools = await this.externalTools();
	}

	unqueue(kind: "steer" | "followUp", index: number, text: string): UserInput {
		const item = kind === "followUp" ? this.queue[index] : undefined;
		if (!item || item.text !== text) throw new AppError("messageChanged");
		this.queue.splice(index, 1);
		this.emitQueue();
		return item;
	}

	messages(): ChatMessage[] {
		return [...this.mapper.messages];
	}
	snapshotState(): RuntimeSnapshot {
		return {
			id: this.id,
			name: this.name,
			cwd: this.cwd,
			messages: this.messages(),
			model: this.model,
			thinkingLevel: this.thinking,
			availableThinkingLevels: this.thoughtOption ? [...this.thoughtOption.values.keys()] : ACP_CAPABILITIES.thinkingLevels,
			isStreaming: this.isStreaming,
			queue: { steering: [], followUp: this.queue.map((q) => q.text) },
		} as RuntimeSnapshot;
	}
	commands(): CommandInfo[] {
		return this.mapper.commands.map((c) => ({ name: c.name, ...(c.description ? { description: c.description } : {}), source: "prompt" as const }));
	}
	tools(): ToolInfo[] {
		return this.busTools.filter((t) => t.name !== "exit_plan_mode").map((t) => ({ name: t.name, description: t.description, active: true }));
	}
	usage(): SessionStats {
		const used = this.mapper.contextTokens;
		const memory = windowMemory(this.services.dataDir);
		memory.set(this.model.provider, this.model.id, this.mapper.contextWindow);
		const window = this.mapper.contextWindow || memory.get(this.model.provider, this.model.id) || 0;
		const t = this.mapper.total;
		return {
			contextTokens: used,
			contextEstimated: used === 0,
			contextWindow: window,
			contextPercent: window > 0 ? Math.min(100, (used / window) * 100) : null,
			breakdown: { system: 0, tools: 0, user: 0, assistant: 0, toolResults: 0, other: 0 },
			totalCost: this.mapper.totalCost,
			inputTokens: t.input,
			outputTokens: t.output,
			cacheReadTokens: t.cacheRead,
			cacheWriteTokens: t.cacheWrite,
		};
	}

	subscribe(listener: (event: SessionEvent) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	async dispose(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		for (const cancel of [...this.cancelWaiters]) cancel();
		if (this.nativeSessionId && this.mapper.messages.length) await this.save();
		clearTimeout(this.saveTimer);
		this.busSession?.close();
		this.grant?.revoke();
		const conn = this.conn;
		this.conn = undefined;
		await conn?.close();
		for (const w of this.idleWaiters.splice(0)) w();
		this.listeners.clear();
	}
}


/** The agent's error, with a pointer to logging in when that is what it is about. */
function authHint(err: unknown): string {
	const message = errText(err);
	if (err instanceof AcpError && err.code === -32000) return `${message} (sign in with the agent's own CLI first, or set its API key in the agent's environment)`;
	return message;
}
