// CodexSession: one `codex app-server` process and one thread behind the runtime-neutral RuntimeSession.
// Model traffic goes through the gateway relay, Bambao tools through the tool bus (as an MCP server),
// approvals through the single PermissionGate (docs/agent-runtime.md §4, §6, §7, §12.2).
import { userMcpServers } from "../user-mcp.ts";
import { copyFile, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { withLoopbackNoProxy } from "../loopback-env.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginTool, PluginToolContext } from "@bambao/plugin-sdk";
import { AppError, gatewayAs, type ChatMessage, type CommandInfo, type LaunchPolicyKey, type ModelRef, type PermissionMode, type PromptDisposition, type SessionEvent, type SessionStats, type ThinkingLevel, type ToolInfo } from "@bambao/protocol";
import type { PermissionGate } from "../../permission-gate.ts";
import { applyPermissionPrompt } from "../../permission-gate.ts";
import { buildHandoff, handoffBlock } from "../handoff.ts";
import type { BusSession } from "../bus/tool-bus.ts";
import { subagentBusTool } from "../bus/subagent-tool.ts";
import type { RelayGrant } from "../relay/gateway-relay.ts";
import { PEER_MCP_SERVER, peerInstructions } from "../peer.ts";
import type { GatewayChoice, PeerAccess, PromptDelivery, RuntimeCapabilities, RuntimeServices, RuntimeSession, RuntimeSnapshot, SessionHooks, SessionInit, SessionRef, UserInput } from "../types.ts";
import { AppServer } from "./app-server.ts";
import { CodexMapper, replayThread } from "./codex-mapper.ts";
import { windowMemory } from "../context-windows.ts";
import type { LaunchPolicy, VeilUpstream } from "../launch-policy.ts";
import type { PolicyApplyResult } from "../policy-coordinator.ts";
import { policyKeys, syncSkillLinks, threadInstructions, veilUpstreamOf, withPolicyKeys } from "./codex-policy.ts";

export const CODEX_CAPABILITIES: RuntimeCapabilities = {
	steering: true,
	followUpQueue: false,
	compaction: "manual+auto",
	fork: false,
	treeNavigation: false,
	rewind: false,
	deleteMessage: false,
	thinkingLevels: ["low", "medium", "high"],
	images: true,
	liveToolListChange: false,
	systemPromptReplace: "restart",
	contextBreakdown: false,
	permissionModes: ["default", "acceptEdits", "plan", "bypassPermissions", "auto"],
	nativeTools: ["exec", "edit", "write", "fetch", "todo"],
};

const CONTEXT_TAG = "bambao-context";

export interface CodexSessionOptions {
	id: string;
	cwd: string;
	init: SessionInit;
	services: RuntimeServices;
	model: ModelRef;
	/** Set when resuming an existing thread. */
	threadId?: string;
	history?: ChatMessage[];
	name?: string;
	executable?: string;
	/** Extra environment from the agent profile. */
	env?: Record<string, string>;
}

type Sandbox = { type: "dangerFullAccess" } | { type: "readOnly"; networkAccess: boolean } | { type: "workspaceWrite"; writableRoots: string[]; networkAccess: boolean; excludeTmpdirEnvVar: boolean; excludeSlashTmp: boolean };

const tomlString = (s: string) => JSON.stringify(s);

/**
 * The text of the user's own Codex config, made safe to embed: a UTF-8/UTF-16 byte order mark is dropped (Windows editors
 * and PowerShell add one, and Codex' TOML parser rejects it mid-file) and lone CR line breaks become LF.
 */
export function decodeUserConfig(raw: Buffer): string {
	let text: string;
	if (raw[0] === 0xff && raw[1] === 0xfe) text = raw.subarray(2).toString("utf16le");
	else if (raw[0] === 0xfe && raw[1] === 0xff) text = Buffer.from(raw.subarray(2)).swap16().toString("utf16le");
	else text = raw.toString("utf8");
	return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

/** Codex reports a config it cannot parse with this wording on the first request. */
export const isConfigLoadError = (err: unknown): boolean => /failed to load configuration/i.test(err instanceof Error ? err.message : String(err));

/** Codex writes a thread to disk with its first turn: one restarted before that cannot be resumed. */
const isMissingRollout = (err: unknown): boolean => /no rollout found/i.test(err instanceof Error ? err.message : String(err));

export class CodexSession implements RuntimeSession {
	readonly capabilities = CODEX_CAPABILITIES;
	readonly id: string;
	readonly cwd: string;
	private threadId = "";
	/** The chat so far, for a thread that replaced one Codex no longer has. Goes with the next turn. */
	private handoff = "";
	private readonly services: RuntimeServices;
	private readonly gate: PermissionGate;
	private readonly hooks: SessionHooks | undefined;
	private readonly initOpts: SessionInit;
	private readonly mapper: CodexMapper;
	private readonly listeners = new Set<(e: SessionEvent) => void>();
	private model: ModelRef;
	private effort: "low" | "medium" | "high" | "xhigh" | undefined;
	private name: string | undefined;
	private server: AppServer | undefined;
	private busSession: BusSession | undefined;
	private grant: RelayGrant | undefined;
	private busTools: PluginTool[] = [];
	/** Skill name -> SKILL.md path, filled by `commands()`. */
	private readonly skills = new Map<string, string>();
	private idleWaiters: (() => void)[] = [];
	private abortRequested = false;
	private pendingError: string | undefined;
	private closed = false;
	/** Set while the process is replaced on purpose, so its exit is not reported as a crash. */
	private rerouting = false;
	private gatewayChoice: GatewayChoice | undefined;
	/** Files and commands of this chat live on another machine. */
	private peer: PeerAccess | undefined;
	private readonly fileItems = new Map<string, any[]>();
	private readonly opts: CodexSessionOptions;
	/** The launch policy the running process was started with. */
	private launchPolicy: LaunchPolicy | undefined;
	/** A newer policy that needs a restart; applied before the next turn starts. */
	private pendingPolicy: LaunchPolicy | undefined;
	/** The process restart in flight, shared by every caller that needs it finished. */
	private restarting: Promise<void> | undefined;
	/** Where Codex' own login sends its traffic (undefined on a Bambao gateway). */
	private nativeUpstream: VeilUpstream | undefined;

	constructor(opts: CodexSessionOptions) {
		this.opts = opts;
		this.id = opts.id;
		this.cwd = opts.cwd;
		this.services = opts.services;
		this.initOpts = opts.init;
		this.gatewayChoice = opts.init.gateway;
		this.peer = opts.init.peer;
		this.gate = opts.init.permission;
		this.hooks = opts.init.hooks;
		this.model = opts.model;
		this.name = opts.name;
		this.threadId = opts.threadId ?? "";
		this.mapper = new CodexMapper({ provider: opts.model.provider, model: () => this.model.id, emit: (e) => this.emit(e) });
		this.mapper.setMessages(opts.history ?? []);
	}

	get nativeId(): string {
		return this.threadId;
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
			for (const w of this.idleWaiters.splice(0)) w();
			this.hooks?.settled?.();
			this.hooks?.sessionsChanged?.();
		}
	}

	get isStreaming(): boolean {
		return this.mapper.running;
	}

	ref(): SessionRef {
		return { runtime: "codex", id: this.id, nativeId: this.threadId };
	}

	// ---------- start ----------

	private async externalTools(): Promise<PluginTool[]> {
		const subagents = subagentBusTool(this.initOpts.subagents, this, this.peer);
		return [...(await this.services.plugins.externalView()).tools.map((t) => t.tool), ...(subagents ? [subagents] : []), this.gate.planExitTool()];
	}

	private async staticContext(): Promise<string> {
		const ctx = await this.services.plugins.collectContextExternal({ prompt: "", cwd: this.cwd, sessionId: this.id, runtime: "codex", permissionMode: this.gate.mode });
		const parts: string[] = [];
		for (const [key, value] of Object.entries(ctx.static.sections)) parts.push(`# ${key}\n${value}`);
		if (ctx.static.guidelines.length) parts.push(`# Guidelines\n${ctx.static.guidelines.map((g) => `- ${g}`).join("\n")}`);
		return parts.join("\n\n");
	}

	private async turnContext(prompt: string): Promise<string> {
		const ctx = await this.services.plugins.collectContextExternal({ prompt, cwd: this.cwd, sessionId: this.id, runtime: "codex", permissionMode: this.gate.mode });
		const draft = { systemPromptOptions: { promptGuidelines: [] as string[], sections: {} as Record<string, string> } };
		applyPermissionPrompt(draft, this.gate.mode, this.gate.unattended);
		return [...ctx.turn, ...Object.values(draft.systemPromptOptions.sections)].filter(Boolean).join("\n\n");
	}

	/** Starts the process and the thread. Called by the runtime before the session is handed out. */
	async start(): Promise<void> {
		const { services } = this;
		const choice = this.gatewayChoice;
		if (choice?.mode === "bambao") {
			const gateway = services.gateway(choice.gatewayId);
			if (!gateway) throw new AppError("gatewayNotFound", { id: choice.gatewayId } as never);
			if (!gatewayAs(gateway, "openai-responses")) throw new AppError("generic");
		}

		this.busTools = await this.externalTools();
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
		if (choice?.mode === "bambao") {
			this.grant = services.relay.grant(this.id, choice.gatewayId, () => {
				const g = services.gateway(choice.gatewayId);
				return g && gatewayAs(g, "openai-responses");
			});
		}

		// Codex reads its provider and MCP server from its own config; a per-session home keeps tokens and threads apart.
		const home = join(services.dataDir, "runtimes", "codex", this.id);
		await mkdir(home, { recursive: true });
		// With its own login Codex keeps the account's auth and config; they are copied into the per-session home.
		const native = choice?.mode !== "bambao";
		const userHome = process.env.CODEX_HOME || join(homedir(), ".codex");
		const userConfig = native ? decodeUserConfig(await readFile(join(userHome, "config.toml")).catch(() => Buffer.alloc(0))) : "";
		if (native) await copyFile(join(userHome, "auth.json"), join(home, "auth.json")).catch(() => undefined);
		this.nativeUpstream = native ? veilUpstreamOf(await readJson(join(home, "auth.json"))) : undefined;
		await this.loadPolicy(home);
		await this.launch(home, native, userConfig);

		try {
			await this.openThread();
		} catch (err) {
			// The account's own config.toml can be malformed (Codex itself would refuse it too). Run without it rather than not at all.
			if (!native || !userConfig.trim() || !isConfigLoadError(err)) throw err;
			services.log.warn(`[codex ${this.id}] ~/.codex/config.toml 无法解析，本次会话忽略它：${err instanceof Error ? err.message : err}`);
			await this.server?.close();
			await this.launch(home, native, "");
			await this.openThread();
		}
	}

	/** Reads the launch policy for this (re)start and links its skills into the per-session home. */
	private async loadPolicy(home: string): Promise<void> {
		// Cleared before the read (which includes it); a change that arrives after the read stays pending for the next turn.
		this.pendingPolicy = undefined;
		this.launchPolicy = await this.initOpts.policy?.(this.id).catch((err: unknown) => {
			this.services.log.warn(`[codex ${this.id}] policy: ${err instanceof Error ? err.message : String(err)}`);
			return undefined;
		});
		await syncSkillLinks(home, this.launchPolicy?.skillDirs ?? []).catch((err: unknown) => this.services.log.warn(`[codex ${this.id}] skills links: ${err instanceof Error ? err.message : String(err)}`));
	}

	/** The model's context window: the gateway's figure, else the size remembered for it, else what Codex reported. */
	private contextWindow(): number | undefined {
		const configured = this.model.provider === "codex" ? undefined : this.services.gateway(this.model.provider)?.models.find((m) => m.id === this.model.id)?.contextWindow;
		return configured || windowMemory(this.services.dataDir).get(this.model.provider, this.model.id) || this.mapper.contextWindow || undefined;
	}

	/** Writes the per-session config.toml and starts the app-server on it. */
	private async launch(home: string, native: boolean, userConfig: string): Promise<void> {
		const { services } = this;
		const busSession = this.busSession;
		if (!busSession) throw new Error("tool bus is not open");
		const keys = policyKeys({ policy: this.launchPolicy, window: this.contextWindow(), nativeUpstream: this.nativeUpstream });
		const toml = [
			...(native ? [withPolicyKeys(userConfig.trimEnd(), keys)] : [
				withPolicyKeys("", keys),
				`model = ${tomlString(this.model.id)}`,
				`model_provider = "bambao"`,
				`check_for_update_on_startup = false`,
				``,
				`[model_providers.bambao]`,
				`name = "Bambao"`,
				`base_url = ${tomlString(`${this.grant?.baseUrl}/v1`)}`,
				`env_key = "BAMBAO_GW_TOKEN"`,
				`wire_api = "responses"`,
			]),
			``,
			`[mcp_servers.bambao]`,
			`url = ${tomlString(busSession.url)}`,
			`bearer_token_env_var = "BAMBAO_MCP_TOKEN"`,
			`default_tools_approval_mode = "approve"`,
			``,
			...(this.peer?.url
				? [`[mcp_servers.${PEER_MCP_SERVER}]`, `url = ${tomlString(this.peer.url)}`, `bearer_token_env_var = "BAMBAO_PEER_TOKEN"`, `default_tools_approval_mode = "approve"`, ``]
				: []),
			...(await userMcpServers(services.plugins)).flatMap((s) => [
				`[mcp_servers.${tomlString(s.name)}]`,
				...(s.type === "http"
					? [`url = ${tomlString(s.url)}`, ...(Object.keys(s.headers).length ? [`http_headers = { ${Object.entries(s.headers).map(([k, v]) => `${tomlString(k)} = ${tomlString(v)}`).join(", ")} }`] : [])]
					: [`command = ${tomlString(s.command)}`, `args = [${s.args.map(tomlString).join(", ")}]`, ...(Object.keys(s.env).length ? [`env = { ${Object.entries(s.env).map(([k, v]) => `${tomlString(k)} = ${tomlString(v)}`).join(", ")} }`] : [])]),
				``,
			]),
		].join("\n");
		await writeFile(join(home, "config.toml"), toml, "utf8");

		this.server = new AppServer({
			env: withLoopbackNoProxy({ ...process.env, ...(this.opts.env ?? {}), CODEX_HOME: home, ...(this.grant ? { BAMBAO_GW_TOKEN: this.grant.token } : {}), BAMBAO_MCP_TOKEN: busSession.token, ...(this.peer?.token ? { BAMBAO_PEER_TOKEN: this.peer.token } : {}) }),
			cwd: this.cwd,
			executable: this.opts.executable,
			onNotification: (method, params) => this.onNotification(method, params),
			onRequest: (method, params) => this.onServerRequest(method, params),
			onExit: (code, stderr) => this.onExit(code, stderr),
			onLog: (line) => services.log.warn(`[codex ${this.id}] ${line}`),
		});
		await this.server.start();
	}

	private async openThread(): Promise<void> {
		const server = this.server;
		if (!server) throw new Error("codex app-server is not running");
		const policy = this.policy();
		const instructions = threadInstructions(this.launchPolicy?.mode, await this.staticContext(), this.peer ? peerInstructions(this.peer) : "");
		if (this.threadId) {
			try {
				await server.request("thread/resume", { threadId: this.threadId, cwd: this.cwd, ...this.modelArg(), approvalPolicy: policy.approval, ...instructions });
				if (!this.mapper.messages.length) {
					const read = await server.request("thread/read", { threadId: this.threadId, includeTurns: true }).catch(() => undefined);
					const turns = read?.thread?.turns;
					if (Array.isArray(turns)) this.mapper.setMessages(replayThread(turns, this.model.provider, this.model.id));
				}
				return;
			} catch (err) {
				if (!isMissingRollout(err)) throw err;
				this.services.log.warn(`[codex ${this.id}] ${err instanceof Error ? err.message : String(err)}; starting a new thread`);
				this.handoff = buildHandoff(this.mapper.messages, "Codex");
			}
		}
		const res = await server.request("thread/start", { cwd: this.cwd, ...this.modelArg(), approvalPolicy: policy.approval, sandbox: sandboxMode(policy.sandbox), ...instructions });
		this.threadId = String(res?.thread?.id ?? "");
		if (!this.threadId) throw new Error("codex did not return a thread id");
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

	/**
	 * Every non-trivial action reaches the gate: Codex asks for anything it does not consider safe ("untrusted"),
	 * and the gate decides by Bambao's permission mode. Only the modes that allow everything skip the questions.
	 */
	private policy(): { approval: "untrusted" | "never"; sandbox: Sandbox } {
		const mode = this.gate.mode;
		// Its own shell and file edits would hit this machine's disk, not the other machine's: leave it nothing to write with.
		if (this.peer) return { approval: "untrusted", sandbox: { type: "readOnly", networkAccess: false } };
		// A mode's tool whitelist is enforced by the gate, so Codex must ask it even where the permission mode would not.
		const whitelisted = Boolean(this.launchPolicy?.mode?.tools.length);
		if (!this.gate.unattended && (mode === "bypassPermissions" || mode === "auto")) return { approval: whitelisted ? "untrusted" : "never", sandbox: { type: "dangerFullAccess" } };
		// On Windows Codex' sandbox needs elevated setup; the gate is the guard there.
		if (process.platform === "win32") return { approval: "untrusted", sandbox: { type: "dangerFullAccess" } };
		// Plan mode needs no read-only sandbox: the gate refuses changes, and the sandbox cannot be widened once the plan is approved mid-turn.
		return { approval: "untrusted", sandbox: { type: "workspaceWrite", writableRoots: [this.cwd], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false } };
	}

	// ---------- server messages ----------

	private onNotification(method: string, params: any): void {
		if (params?.threadId && params.threadId !== this.threadId) return;
		if (method === "item/started" && params?.item?.type === "fileChange") this.fileItems.set(params.item.id, params.item.changes ?? []);
		this.mapper.handle(method, params);
		if (method === "turn/completed") {
			const turn = params?.turn ?? {};
			const aborted = turn.status === "interrupted" || this.abortRequested;
			this.abortRequested = false;
			let error: string | undefined;
			if (turn.status === "failed") error = String(turn.error?.message ?? "turn failed");
			this.pendingError = error;
			this.mapper.finish(aborted, error);
		}
	}

	private async onServerRequest(method: string, params: any): Promise<unknown> {
		switch (method) {
			case "item/commandExecution/requestApproval": {
				const v = await this.gate.evaluate({ toolName: "bash", input: { command: String(params?.command ?? "") }, readOnly: false, cwd: this.cwd });
				return { decision: v ? "decline" : "accept" };
			}
			case "item/fileChange/requestApproval": {
				const changes = this.fileItems.get(String(params?.itemId)) ?? [];
				const first = changes[0];
				const add = changes.length === 1 && first?.kind?.type === "add";
				const input = add ? { path: String(first.path), content: String(first.diff ?? "") } : { path: changes.map((c) => c.path).join(", "), edits: [{ oldText: "", newText: changes.map((c) => c.diff).join("\n") }] };
				const v = await this.gate.evaluate({ toolName: add ? "write" : "edit", input, readOnly: false, cwd: this.cwd });
				return { decision: v ? "decline" : "accept" };
			}
			case "applyPatchApproval":
			case "execCommandApproval": {
				const command = Array.isArray(params?.command) ? params.command.join(" ") : String(params?.command ?? "");
				const v = await this.gate.evaluate({ toolName: method === "execCommandApproval" ? "bash" : "edit", input: method === "execCommandApproval" ? { command } : { path: "", edits: [] }, readOnly: false, cwd: this.cwd });
				return { decision: v ? "denied" : "approved" };
			}
			case "item/permissions/requestApproval":
				return { decision: "decline" };
			case "mcpServer/elicitation/request":
				return { action: "decline" };
			default:
				throw new Error(`unsupported request ${method}`);
		}
	}

	private onExit(code: number | null, stderr: string): void {
		if (this.closed || this.rerouting) return;
		const message = `codex exited (${code})${stderr ? `: ${stderr.trim().split("\n").at(-1)}` : ""}`;
		this.services.log.warn(`[codex ${this.id}] ${message}`);
		this.server = undefined;
		this.pendingError = message;
		if (this.mapper.running) this.mapper.finish(this.abortRequested, message);
	}

	// ---------- RuntimeSession ----------

	private async ensureServer(): Promise<AppServer> {
		if (this.server?.running) return this.server;
		// The process died (crash, killed): start a fresh one on the same thread.
		await this.start();
		return this.server!;
	}

	async prompt(input: UserInput, _delivery: PromptDelivery): Promise<PromptDisposition> {
		if (this.closed) throw new AppError("sessionNotFound", { id: this.id });
		// Settings that Codex reads at launch: restart on the same thread before the turn, never for a steer.
		await this.applyPendingPolicy();
		const server = await this.ensureServer();
		const wasRunning = this.mapper.running && Boolean(this.mapper.turnId);
		const items: any[] = [];
		const context = wasRunning ? "" : await this.turnContext(input.text).catch(() => "");
		// The caller's handoff already holds the chat; ours covers a thread lost without one.
		const carried = input.context || (this.handoff ? handoffBlock(this.handoff) : "");
		if (carried && !wasRunning) items.push({ type: "text", text: carried, text_elements: [] });
		if (context) items.push({ type: "text", text: `<${CONTEXT_TAG}>\n${context}\n</${CONTEXT_TAG}>`, text_elements: [] });
		// `/skill-name args` selects a skill the way Codex's own UI does.
		const slash = /^\/(\S+)/.exec(input.text.trimStart())?.[1];
		if (slash && !this.skills.size) await this.commands();
		const skillPath = slash ? this.skills.get(slash) : undefined;
		if (slash && skillPath) items.push({ type: "skill", name: slash, path: skillPath });
		if (input.text) items.push({ type: "text", text: input.text, text_elements: [] });
		for (const img of input.images ?? []) items.push({ type: "image", url: `data:${img.mimeType};base64,${img.data}` });
		this.mapper.user(input.images?.length ? [...(input.text ? [{ type: "text", text: input.text }] : []), ...input.images] : input.text);
		if (wasRunning) {
			await server.request("turn/steer", { threadId: this.threadId, input: items, expectedTurnId: this.mapper.turnId });
			return "queued";
		}
		const policy = this.policy();
		this.pendingError = undefined;
		await server.request("turn/start", {
			threadId: this.threadId,
			input: items,
			cwd: this.cwd,
			...this.modelArg(),
			approvalPolicy: policy.approval,
			sandboxPolicy: policy.sandbox,
			...(this.effort ? { effort: this.effort } : {}),
		});
		this.handoff = "";
		return "started";
	}

	async abort(): Promise<void> {
		if (!this.server?.running || !this.mapper.running) return;
		this.abortRequested = true;
		const turnId = this.mapper.turnId;
		if (turnId) await this.server.request("turn/interrupt", { threadId: this.threadId, turnId }).catch(() => undefined);
	}

	waitForIdle(): Promise<void> {
		if (!this.mapper.running) return Promise.resolve();
		return new Promise((resolve) => this.idleWaiters.push(resolve));
	}

	async run(input: UserInput): Promise<void> {
		this.pendingError = undefined;
		const idle = new Promise<void>((resolve) => this.idleWaiters.push(resolve));
		await this.prompt(input, "send");
		await idle;
		if (this.pendingError) throw new Error(this.pendingError);
	}

	lastReply(): string {
		return this.mapper.lastReply();
	}

	/** `model` is left out for the account default, so Codex uses what its own configuration says. */
	private modelArg(): { model?: string } {
		return this.model.provider === "codex" && this.model.id === DEFAULT_MODEL ? {} : { model: this.model.id };
	}

	async setModel(model: ModelRef): Promise<void> {
		const next: GatewayChoice = model.provider === "codex" ? { mode: "native" } : { mode: "bambao", gatewayId: model.provider, model };
		const current = this.gatewayChoice;
		const changed = (current?.mode ?? "native") !== next.mode || (current?.mode === "bambao" && next.mode === "bambao" && current.gatewayId !== next.gatewayId);
		if (changed && this.mapper.running) throw new AppError("waitForReply");
		this.model = model;
		if (changed) {
			// Another route means another provider config: replace the process, resuming the same thread.
			this.gatewayChoice = next;
			await this.restartProcess();
		}
		this.emit({ type: "model_changed", model });
	}

	/**
	 * Restarts an idle process that runs on an outdated policy. Concurrent callers share one restart; while one is in
	 * flight nothing else starts a process.
	 */
	private async applyPendingPolicy(): Promise<void> {
		if (this.restarting) return this.restarting;
		if (this.pendingPolicy && !this.mapper.running) await this.restartProcess();
	}

	/**
	 * Replaces the process (new config, newest launch policy) and resumes the same thread. Restarts run one after another;
	 * the pending policy is taken when a restart begins, so a change applied while it runs stays pending for the next turn.
	 */
	private restartProcess(): Promise<void> {
		const previous = this.restarting ?? Promise.resolve();
		const run = previous
			.catch(() => undefined)
			.then(() => {
				this.pendingPolicy = undefined;
				return this.replaceProcess();
			});
		const tracked: Promise<void> = run.finally(() => {
			if (this.restarting === tracked) this.restarting = undefined;
		});
		this.restarting = tracked;
		return tracked;
	}

	private async replaceProcess(): Promise<void> {
		this.rerouting = true;
		try {
			this.busSession?.close();
			this.grant?.revoke();
			this.grant = undefined;
			await this.server?.close();
			this.server = undefined;
			await this.start();
		} finally {
			this.rerouting = false;
		}
	}

	/** MCP changes keep their live reload (`refreshTools`); every other key is read at launch and waits for the next turn. */
	applyPolicy(next: LaunchPolicy, changed: LaunchPolicyKey[]): PolicyApplyResult {
		const live = changed.filter((key) => key === "mcp");
		const nextTurn = changed.filter((key) => key !== "mcp");
		if (nextTurn.length && !this.closed) this.pendingPolicy = next;
		return { live, nextTurn, unsupported: [] };
	}
	async setThinking(level: ThinkingLevel): Promise<void> {
		const wantsMore = level === "xhigh" || level === "max";
		this.effort = level === "low" || level === "medium" || level === "high" ? level : level === "off" || level === "minimal" ? "low" : wantsMore && this.availableLevels().includes("xhigh") ? "xhigh" : "high";
		this.emit({ type: "thinking_level_changed", level });
	}
	async setPermissionMode(mode: PermissionMode): Promise<void> {
		this.gate.setMode(mode);
	}
	setName(name: string): void {
		this.name = name;
		this.emit({ type: "session_info_changed", name });
		this.hooks?.sessionsChanged?.();
		if (this.server?.running && this.threadId) void this.server.request("thread/name/set", { threadId: this.threadId, name }).catch(() => undefined);
	}
	async refreshTools(): Promise<void> {
		this.busTools = await this.externalTools();
		// Codex does not react to list_changed (§12.2): ask it to reload its MCP servers before the next turn.
		await this.server?.request("config/mcpServer/reload", {}).catch(() => undefined);
	}

	async compact(): Promise<void> {
		if (!this.server?.running) return;
		this.emit({ type: "compaction_start", reason: "manual" });
		try {
			await this.server.request("thread/compact/start", { threadId: this.threadId });
			this.emit({ type: "compaction_end", reason: "manual", aborted: false });
		} catch (err) {
			this.emit({ type: "compaction_end", reason: "manual", aborted: false, errorMessage: err instanceof Error ? err.message : String(err) });
		}
	}

	/** Codex takes up to xhigh; a Center model whose thinking cap is xhigh or max opens it, the rest stop at high. */
	private availableLevels(): ThinkingLevel[] {
		const m = this.model.provider === "codex" ? undefined : this.services.gateway(this.model.provider)?.models.find((x) => x.id === this.model.id);
		return m?.reasoning && (m.xhigh || m.max) ? [...CODEX_CAPABILITIES.thinkingLevels, "xhigh"] : CODEX_CAPABILITIES.thinkingLevels;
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
			thinkingLevel: this.effort ?? "medium",
			availableThinkingLevels: this.availableLevels(),
			isStreaming: this.isStreaming,
			queue: { steering: [], followUp: [] },
		} as RuntimeSnapshot;
	}
	/** Codex has no slash commands over the app-server; its skills are what `/` offers. */
	async commands(): Promise<CommandInfo[]> {
		if (this.closed) return [];
		try {
			const server = await this.ensureServer();
			const res = await server.request("skills/list", { cwds: [this.cwd] });
			this.skills.clear();
			const out: CommandInfo[] = [];
			for (const entry of Array.isArray(res?.data) ? res.data : []) {
				for (const s of Array.isArray(entry?.skills) ? entry.skills : []) {
					if (!s?.name || s.enabled === false || this.skills.has(s.name)) continue;
					this.skills.set(s.name, String(s.path));
					out.push({ name: s.name, description: String(s.interface?.shortDescription ?? s.shortDescription ?? s.description ?? ""), source: "skill" });
				}
			}
			return out;
		} catch (err) {
			this.services.log.warn(`[codex ${this.id}] skills: ${err instanceof Error ? err.message : String(err)}`);
			return [];
		}
	}
	tools(): ToolInfo[] {
		return this.busTools.filter((t) => t.name !== "exit_plan_mode").map((t) => ({ name: t.name, description: t.description, active: true }));
	}
	usage(): SessionStats {
		const t = this.mapper.total;
		const memory = windowMemory(this.services.dataDir);
		memory.set(this.model.provider, this.model.id, this.mapper.contextWindow);
		// Codex reports its window with the first turn: until then, the size this model had last time.
		const window = this.mapper.contextWindow || memory.get(this.model.provider, this.model.id) || 0;
		return {
			contextTokens: this.mapper.contextTokens,
			contextEstimated: this.mapper.contextTokens === 0,
			contextWindow: window,
			contextPercent: window > 0 && this.mapper.contextTokens > 0 ? Math.min(100, (this.mapper.contextTokens / window) * 100) : null,
			breakdown: { system: 0, tools: 0, user: 0, assistant: 0, toolResults: 0, other: 0 },
			totalCost: 0,
			inputTokens: t.input,
			outputTokens: t.output,
			cacheReadTokens: t.cacheRead,
			cacheWriteTokens: 0,
		};
	}

	subscribe(listener: (event: SessionEvent) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	async dispose(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		this.busSession?.close();
		this.grant?.revoke();
		await this.server?.close();
		for (const w of this.idleWaiters.splice(0)) w();
		this.listeners.clear();
	}
}

function sandboxMode(s: Sandbox): "danger-full-access" | "read-only" | "workspace-write" {
	return s.type === "dangerFullAccess" ? "danger-full-access" : s.type === "readOnly" ? "read-only" : "workspace-write";
}

/** A JSON file's content, or undefined when it is missing or unreadable. */
async function readJson(path: string): Promise<unknown> {
	try {
		return JSON.parse(await readFile(path, "utf8")) as unknown;
	} catch {
		return undefined;
	}
}

function asObject(v: unknown): Record<string, unknown> {
	return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Codex picks the model from the account's own configuration when none is named. */
export const DEFAULT_MODEL = "default";

export { CONTEXT_TAG };
