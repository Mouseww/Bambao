import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { DEFAULT_CATALOG_URL, listModels, matchModelDefaults, mergeGatewayUpdate, type ModelCatalog, parseModelCatalog, redactGateway } from "@bambao/gateway";
import type { CompleteOptions, AgentRunOptions, AgentRunResult, OpenSessionOptions, BambaoPlugin, SessionSignalKind, StreamPublishOptions, WorkspaceChat } from "@bambao/plugin-sdk";
import {
	type AgentProfile,
	type AgentUpdateInfo,
	AppError,
	BAMBAO_GATEWAY_ID,
	withAttachmentNote,
	type ChatMessage,
	type SessionStats,
	encodeError,
	type ModelPricing,
	type CommandInfo,
	type DirListing,
	type HostSettings,
	parseGoalCommand,
	parseAskCommand,
	ASK_COMMAND,
	CHOICE_PLUGIN,
	CHOICE_TOPIC,
	type ChoicePending,
	type AskTarget,
	type ImageContent,
	type MessageRef,
	type ModelInfo,
	type ModelRef,
	type PermissionMode,
	PROTOCOL_VERSION,
	PERMISSION_MODES,
	THINKING_LEVELS,
	type ThinkingLevel,
	type Caller,
	type PromptDisposition,
	type ReplySuggestion,
	type RpcMethod,
	type RpcParams,
	type GatewayChoice,
	type RpcResult,
	type RuntimeCapabilities,
	type RuntimeInfo,
	type RuntimeKind,
	type ServerRpcMethod,
	agentPreset,
	BUILTIN_AGENTS,
	type SessionEvent,
	type SessionSnapshot,
	type SessionSummary,
	type SessionWorktree,
	type SubagentRun,
	type DefaultModelSurface,
	type SubscriptionModel,
	type WorktreeSetting,
	type WorktreeStrategy,
	type UIRequest,
	type RunAccess,
	GOAL_DEFAULT_TURNS,
	GOAL_MAX_TURNS,
	CONTEXT_MODES,
	type ContextMode,
	promptMarks,
	splitReferenceNote,
} from "@bambao/protocol";
import { ToolBus } from "./agent/bus/tool-bus.ts";
import { goalFocus } from "./agent/goal-focus.ts";
import { workingRules } from "./agent/working-rules.ts";
import { isCodingProject } from "./agent/pi/harness/tool-groups.ts";
import { PolicyCoordinator } from "./agent/policy-coordinator.ts";
import { isShareIdentity, ShareGuard } from "./share/guard.ts";
import { modeWithin } from "./share/policy.ts";
import { collectFiles, packBundle, saveSnapshotFile, SNAPSHOT_VERSION, snapshotSlug, unpackBundle, writeFiles } from "./share/snapshot.ts";
import { ShareStore, viewOf } from "./share/store.ts";
import { readClaudeHistory } from "./agent/claude-code/cc-history.ts";
import { bundledClaudeBinary, bundledClaudeVersion, ClaudeCodeRuntime } from "./agent/claude-code/cc-runtime.ts";
import { CodexRuntime } from "./agent/codex/codex-runtime.ts";
import { CODEX_CAPABILITIES } from "./agent/codex/codex-session.ts";
import { OpenCodeRuntime } from "./agent/opencode/opencode-runtime.ts";
import { AcpRuntime } from "./agent/acp/acp-runtime.ts";
import { ACP_CAPABILITIES } from "./agent/acp/acp-session.ts";
import { OPENCODE_CAPABILITIES } from "./agent/opencode/opencode-session.ts";
import { CC_CAPABILITIES } from "./agent/claude-code/cc-session.ts";
import { transferTranscript } from "./agent/claude-code/cc-transfer.ts";
import type { PiRuntime } from "./agent/pi/pi-runtime.ts";
import type { SubscriptionLogins } from "./agent/pi/subscriptions.ts";
import { piUpdateInfo } from "./agent/pi/pi-update.ts";
import { PI_CAPABILITIES } from "./agent/pi/capabilities.ts";
import { estimateTranscript } from "./agent/pi/tokens.ts";
import { collectUsage, UsageLedger } from "./usage.ts";
import { cleanSyncSettings, emptyReport, pickSyncSettings, SyncLedger } from "./sync.ts";
import { installOptionalPackage, isOptionalPackage, OPTIONAL_PACKAGES, type OptionalPackageId, optionalPackageStatus, uninstallOptionalPackage } from "./optional-packages.ts";
import { isPiMissing, piAgentDir } from "./pi-paths.ts";
import { buildHandoff, handoffBlock } from "./agent/handoff.ts";
import { CenterService } from "./center.ts";
import { DeviceHub, deviceGateways, deviceIdOf, DeviceModels, DeviceModelsCache, isDeviceProvider, messagesGatewayOf, PI_STREAM_METHOD, registerPiServe } from "./devices/index.ts";
import { PluginMarket } from "./plugin-market.ts";
import { GatewayRelay, type RelayGateway } from "./agent/relay/gateway-relay.ts";
import { SessionIndex } from "./agent/session-index.ts";
import { firstUserText } from "./first-text.ts";
import { peerFromGrant } from "./agent/peer.ts";
import { Devices, deviceAgentId, infoOf, parseDeviceAgent } from "./agent/remote/devices.ts";
import type { PeerLender } from "./agent/remote/lender.ts";
import { RemoteAgentRuntime } from "./agent/remote/remote-runtime.ts";
import type { AgentRuntime, PeerAccess, ResumeInit, RuntimeServices, RuntimeSession, SessionHooks, SessionRef } from "./agent/types.ts";
import { toModelRef } from "./events.ts";
import { GoalTracker, type GoalView } from "./goal.ts";
import { replyAsMain } from "./ask/parallel-reply.ts";
import { AskService, completeText, type AskModel } from "./ask/service.ts";
import { AskStore } from "./ask/store.ts";
import { Supervisor } from "./ask/supervisor.ts";
import { listExternalApps, openInExternalApp, openUrlNative, pickFolderNative } from "./native-dialog.ts";
import { checkImages, imageOnlyTitle, titleWithoutNote } from "./images.ts";
import { cleanTitle, TITLE_TIMEOUT_MS, titleRequest } from "./session-title.ts";
import { parseSuggestions, SUGGEST_TIMEOUT_MS, SUGGESTIONS_PLUGIN, suggestRequest } from "./reply-suggestions.ts";
import { extraRoots, issuePanelTicket, issueTicket, panelTicketValid, readChunk, resolveDownload, takeTicket } from "./downloads.ts";
import { UPLOAD_ROOT, pruneUploads, removeSessionUploads, saveAttachments } from "./uploads.ts";
import { fullResultContent, slimMessage, slimMessages } from "./slim.ts";
import { PermissionGate } from "./permission-gate.ts";
import { PermissionStore } from "./permission-store.ts";
import { AGENT_PACKAGES, agentEntry, agentStatuses, cliVersion, compareVersions, installAgentCli, installScriptOf, isManaged, latestVersion, npmAvailable, npmPrefixOf, runInstallScript, uninstallAgentCli, withAgentBin } from "./agent/install.ts";
import { bootstrap, progress, type Runtime } from "./runtime.ts";
import { AgentStore, Capacity, DEFAULT_LIMITS, type SubagentLimits, LimitsStore, runClaude, runCodex, SubagentRuntime } from "@bambao/subagents";
import { UIBridge } from "./ui-bridge.ts";
import { ceilingFor, clampAccess } from "./access.ts";
import { UnreadStore } from "./unread.ts";
import { normalizeDir, WorkspaceStore, workspaceId } from "./workspaces.ts";
import { cloneRepo } from "./clone.ts";
import { GitMissingError, WorktreeManager } from "./worktree.ts";
import { DEFAULT_COMPACT_PERCENT } from "./agent/pi/compaction.ts";
import tauriConf from "../../../apps/desktop/src-tauri/tauri.conf.json" with { type: "json" };

// Single source of truth shared with the desktop release (the tag must match it).
export const BAMBAO_VERSION: string = tauriConf.version;

/** Fire-and-forget: the file manager's own exit code is meaningless (explorer.exe exits 1 on success). */
/** Resolves once the file manager launched; rejects when there is none (a phone host has no xdg-open), so the click is not silent. */
function openInFileManager(dir: string): Promise<void> {
	const [cmd, args] = process.platform === "win32" ? ["explorer.exe", [dir]] : process.platform === "darwin" ? ["open", [dir]] : ["xdg-open", [dir]];
	return new Promise((resolve, reject) => {
		const child = spawn(cmd as string, args as string[], { detached: true, stdio: "ignore" });
		child.once("error", reject);
		child.once("spawn", () => {
			child.unref();
			resolve();
		});
	});
}

export interface HostListener {
	event(sessionId: string, event: SessionEvent): void;
	uiRequest(sessionId: string, request: UIRequest): void;
	uiResolved(sessionId: string, requestId: string): void;
	sessionsChanged(): void;
	gatewaysChanged(): void;
	pluginsChanged(): void;
	pluginNotify(plugin: string): void;
	/** Live data for clients watching a plugin topic (PluginContext.stream); hosts without live clients leave it out. */
	pluginEvent?(plugin: string, topic: string, data: unknown, options?: StreamPublishOptions): void;
	/** My devices changed (list, presence, open switch, serving); hosts without live clients leave it out. */
	devicesChanged?(): void;
}

export interface BambaoHostOptions {
	dataDir?: string;
	/** Default working directory for new sessions. */
	cwd?: string;
	builtinPlugins?: BambaoPlugin[];
	listener: HostListener;
	/** Lends a folder of this machine to a chat whose agent runs on another machine; provided by the server. */
	peers?: PeerLender;
}

/** How many trailing messages of a conversation are carried over for display when it continues in another runtime. */
/** A signal carries the user's words, capped so a pasted wall of text never rides along. */
const SIGNAL_TEXT_MAX = 2000;
const PLUGIN_COMPLETE_TIMEOUT_MS = 120_000;
const SEED_MESSAGES = 200;
const MAX_WARMED = 3;
/**
 * What is done in a chat that is on screen. The server may have let go of it meanwhile (restarted, a run released it, a
 * warm one evicted), so these open it again instead of failing with "not open".
 */
const REOPENS: ReadonlySet<RpcMethod> = new Set<RpcMethod>([
	"chat.prompt",
	"chat.abort",
	"chat.compact",
	"message.delete",
	"message.retry",
	"message.edit",
	"message.fork",
	"model.set",
	"thinking.set",
	"permission.set",
	"commands.list",
	"session.stats",
	"subagent.detail",
	"goal.set",
	"goal.control",
	"goal.setTurns",
	"goal.setObjective",
	"ask.send",
	"ask.relay",
	"ask.proposal",
	"ask.watch",
	"ask.watchControl",
]);
/** The window assumed for a chat whose runtime has not reported one yet. */
const DEFAULT_CONTEXT_WINDOW = 200_000;

/**
 * Index where the last `turns` turns of `messages[0..end)` begin. A turn starts at a user message, so a reply and its
 * tool calls are never split from the question; 0 when the whole range is shorter than that.
 */
/**
 * How much of a conversation goes out at a time is the server's call, whatever a client asks: the latest OPEN_TURNS turns
 * when one opens, PAGE_TURNS more per page when scrolling up, and either way no more than about PAGE_BYTES (after tool
 * results are cut down) unless a single turn is bigger. A client may ask for fewer, never more.
 */
export const OPEN_TURNS = 6;
export const PAGE_TURNS = 10;
export const PAGE_BYTES = 160 * 1024;

const MAX_PAGE_BYTES = 1024 * 1024;

/** Prefer whole turns up to the soft budget. Split oversized turns at message boundaries,
 * always returning at least one message when history remains, even if it alone exceeds the cap. */
export function tailPage(messages: readonly ChatMessage[], end: number, turns: number, budget = PAGE_BYTES): { messages: ChatMessage[]; offset: number } {
	const newestFirst: ChatMessage[] = [];
	let bytes = 2; // JSON array brackets
	let seen = 0;
	let start = 0;
	for (let i = end - 1; i >= 0; i--) {
		const m = slimMessage(messages[i]!);
		const size = Buffer.byteLength(JSON.stringify(m)) + (newestFirst.length ? 1 : 0);
		if (newestFirst.length && bytes + size > MAX_PAGE_BYTES) {
			start = i + 1;
			break;
		}
		newestFirst.push(m);
		bytes += size;
		if (m.role === "user" && (++seen >= turns || bytes >= budget)) {
			start = i;
			break;
		}
	}
	// Ran out of history before either limit: everything up to `end` goes, including anything before the first user message.
	return { messages: newestFirst.reverse(), offset: start };
}

/** A client's requested number of turns, held to the server's limit. */
const turnsWanted = (asked: number | undefined, limit: number) => (asked && asked > 0 ? Math.min(Math.floor(asked), limit) : limit);

export function turnStart(messages: readonly { role: string }[], end: number, turns: number): number {
	let seen = 0;
	for (let i = end - 1; i >= 0; i--) {
		if (messages[i]?.role !== "user") continue;
		if (++seen === turns) return i;
	}
	return 0;
}
/** Offered in every chat's slash menu, whatever the agent. */
/** Opens a message the user approved in 问一下 and sent to the main agent, so the chat shows where it came from. */
const ASK_RELAY_PREFIX = "[Sent from 问一下 with the user's approval]";
const ASK_WATCH_PREFIX = "[Sent from 问一下, which the user put in charge of this goal]";
/** Most questions to the agents of one conversation being answered at the same time. */
const MAX_PARALLEL_REPLIES = 3;
const ASK_SLASH_COMMAND: CommandInfo = { name: ASK_COMMAND.slice(1), description: "问一下: ask about this conversation in the side panel; nothing is added to the chat", source: "builtin" };
const GOAL_COMMAND: CommandInfo = { name: "goal", description: "Set an objective; the agent keeps working on its own until it is done (/goal pause | resume | clear)", source: "builtin" };

const BUILTIN_IDS: readonly string[] = BUILTIN_AGENTS.map((a) => a.id);
const CAPABILITIES: Record<Exclude<RuntimeKind, "pi">, RuntimeCapabilities> = { "claude-code": CC_CAPABILITIES, codex: CODEX_CAPABILITIES, opencode: OPENCODE_CAPABILITIES, acp: ACP_CAPABILITIES };
const KIND_LABEL: Record<RuntimeKind, string> = { pi: "PI", "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", acp: "ACP agent" };

interface LiveSession {
	session: RuntimeSession;
	bridge: UIBridge;
	gate: PermissionGate;
	subagents: SubagentRuntime;
	/** Transcript from another runtime, handed to the model on the first prompt only. */
	handoff?: string;
}

type Handlers = { [M in Exclude<RpcMethod, ServerRpcMethod>]: (params: RpcParams<M>, caller?: Caller) => Promise<RpcResult<M>> | RpcResult<M> };

/** Embeddable Bambao host: one agent runtime, many sessions, all exposed through the RPC surface. */
/** How long a new chat waits for git to make its checkout, and for the optional pull before it. */
const WORKTREE_BUDGET_MS = 8_000;
const WORKTREE_PULL_MS = 2_000;

export class BambaoHost {
	/** Tells every client the gateway and sign-in state changed (models may differ now). */
	notifyGatewaysChanged(): void {
		this.listener.gatewaysChanged();
	}

	readonly runtime: Runtime;
	/** Null when the PI agent is not installed: the other runtimes keep working and PI is offered for install. */
	private readonly pi: PiRuntime | null;
	private readonly cwd: string;
	private readonly live = new Map<string, LiveSession>();
	private readonly opening = new Map<string, Promise<LiveSession>>();
	private readonly paths = new Map<string, string>();
	private readonly pendingReload = new Set<string>();
	/** Chats whose title is being written, so a quick second message does not start another request. */
	private readonly titling = new Set<string>();
	private readonly listener: HostListener;
	private readonly workspaces: WorkspaceStore;
	private readonly unread: UnreadStore;
	private readonly center: CenterService;
	/** My devices: the Center link, E2E sessions with the account's other devices, and the work run for them. */
	readonly deviceHub: DeviceHub;
	/** The PI models of the account's other devices, one provider per device (absent without PI). */
	private readonly deviceModels: DeviceModels | undefined;
	private readonly stopPiServe: (() => void) | undefined;
	private readonly pluginMarket: PluginMarket;
	private readonly pluginMarketTimers: ReturnType<typeof setTimeout>[] = [];
	private readonly worktrees: WorktreeManager;
	private readonly index: SessionIndex;
	private readonly syncLedger: SyncLedger;
	private readonly permissions: PermissionStore;
	/** Launch policy (compaction, mode, veil, skills, MCP) of every live chat. */
	private readonly policies: PolicyCoordinator;
	/** Point-to-point sharing: grants, and the checks every guest call goes through. */
	readonly shares: ShareGuard;
	/** Other machines whose agents this one may use. */
	readonly devices: Devices;
	private readonly peers: PeerLender | undefined;
	private readonly externalRuntimes = new Map<string, AgentRuntime>();
	/** Runtimes replaced after a profile edit; what they keep across chats (a shared server) stops with the host. */
	private readonly retiredRuntimes: AgentRuntime[] = [];
	private externalServices: Promise<RuntimeServices> | undefined;
	/** /goal: keeps a conversation going on its own until the agent reports its objective done. */
	private readonly goals = new GoalTracker({
		prompt: (id, text) => this.prompt(id, text, undefined, undefined),
		view: (id) => this.goalView(id),
		emit: (id, goal) => this.listener.event(id, { type: "goal_update", goal }),
		defaultTurns: () => this.runtime.config.get().goalTurns || GOAL_DEFAULT_TURNS,
		file: () => join(this.runtime.dataDir, "goals.json"),
	});
	/** 问一下 (/btw): read-only questions about a conversation, answered beside it and saved apart from it. */
	private readonly askStore = new AskStore(() => join(this.runtime.dataDir, "sessions", "ask"));
	private readonly ask: AskService = new AskService({
		store: this.askStore,
		messages: (id) => this.require(id).session.messages(),
		model: (id, preferred) => this.askModel(id, preferred ?? this.defaultModelFor("ask")),
		defaultThinking: () => this.defaultThinking(),
		emit: (id, event) => this.listener.event(id, event),
		// The side agent can look at the subagents and propose messages; nothing it proposes leaves without the user's approval.
		link: {
			progress: (id, run) => this.require(id).subagents.progress(run),
			subagent: (id, run) => {
				const found = this.live.get(id)?.subagents.list().find((r) => r.id === run);
				return found ? { id: found.id, agent: found.agent } : undefined;
			},
			deliver: (id, to, text) => this.deliverFromAsk(id, to, text),
			askMain: (id, question, signal) => this.replyForMain(id, question, "the side assistant", signal),
			askSubagent: (id, run, question, signal) => this.parallelReply(id, () => this.require(id).subagents.ask(run, question, signal)),
		},
	});

	/** 问一下 in charge of a goal: it drives the main agent, which needs no approval per message. */
	private readonly watch: Supervisor = new Supervisor({
		store: this.askStore,
		model: (id) => this.ask.modelFor(id),
		messages: (id) => this.require(id).session.messages(),
		view: (id) => this.goalView(id),
		instruct: (id, text) => this.prompt(id, `${ASK_WATCH_PREFIX}\n${text}`, undefined, undefined),
		askMain: (id, question, signal) => this.replyForMain(id, question, "the side assistant in charge of the goal", signal),
		progress: (id) => this.require(id).subagents.progress(),
		answerChoice: async (pendingId, answers) => {
			const result = await this.runtime.plugins.rpcs.get(`${CHOICE_PLUGIN}/answer`)?.({ id: pendingId, answers });
			return (result as { ok?: boolean } | undefined)?.ok === true;
		},
		changed: (id) => this.ask.announce(id),
	});

	/** One running-slot pool for every chat: ten chats must not mean ten parallel batches. */
	private readonly subagentSlots = new Capacity(() => this.subagentLimits.maxParallel);
	private subagentLimits: SubagentLimits = { ...DEFAULT_LIMITS };
	private subagentLimitsAt = 0;

	/** Subagent caps, re-read from settings at most every few seconds so every chat's admission check is cheap. */
	private async subagentCaps(): Promise<SubagentLimits> {
		if (Date.now() - this.subagentLimitsAt < 5000) return this.subagentLimits;
		try {
			this.subagentLimits = await LimitsStore.at(this.pi?.agentDir ?? piAgentDir()).read();
			this.subagentLimitsAt = Date.now();
		} catch {
			// keep the last known caps
		}
		return this.subagentLimits;
	}

	private readonly usageLedger: UsageLedger;

	private constructor(runtime: Runtime, pi: PiRuntime | null, options: BambaoHostOptions) {
		this.runtime = runtime;
		this.pi = pi;
		this.cwd = options.cwd ?? process.cwd();
		this.listener = options.listener;
		this.peers = options.peers;
		this.usageLedger = new UsageLedger(join(runtime.dataDir, "usage-ledger.jsonl"));
		this.devices = new Devices(join(runtime.dataDir, "devices.json"));
		this.workspaces = new WorkspaceStore(join(runtime.dataDir, "workspaces.json"));
		this.unread = new UnreadStore(join(runtime.dataDir, "unread.json"));
		this.center = new CenterService({
			dataDir: runtime.dataDir,
			config: runtime.config,
			version: BAMBAO_VERSION,
			gatewayChanged: () => {
				this.pi?.syncGateways();
				this.listener.gatewaysChanged();
			},
			authChanged: () => this.deviceHub.authChanged(),
		});
		this.deviceHub = new DeviceHub({
			credentials: () => this.center.linkCredentials(),
			signedIn: () => this.center.signedIn(),
			isOpen: () => runtime.config.get().devicesOpen,
			appVersion: BAMBAO_VERSION,
			onChanged: () => this.listener.devicesChanged?.(),
			log: (m) => console.info(m),
		});
		if (pi) {
			const hub = this.deviceHub;
			const serveSource = { ...pi.deviceServeSource(() => runtime.config.get().hiddenModels), messagesGateway: (provider: string, id: string) => messagesGatewayOf(runtime.config.gateways(), provider, id) };
			this.stopPiServe = registerPiServe(hub, serveSource, { log: (m) => console.info(m) });
			const deviceModels = new DeviceModels({
				hub,
				cache: new DeviceModelsCache(join(runtime.dataDir, "device-models.json")),
				piVersion: pi.version,
				apply: (specs) =>
					pi.setDeviceProviders(specs, {
						status: (id) => deviceModels.status(id),
						online: (id) => deviceModels.online(id),
						stream: (id, params, { signal, onEvent }) => hub.request(id, PI_STREAM_METHOD, params, { noTimeout: true, signal, onEvent }),
						resetSession: (id) => hub.resetSession(id),
					}),
				onChanged: () => this.listener.devicesChanged?.(),
				log: (m) => console.info(m),
			});
			this.deviceModels = deviceModels;
		}
		this.worktrees = new WorktreeManager(runtime.dataDir);
		this.syncLedger = new SyncLedger(join(runtime.dataDir, "sessions", "sync-ledger.json"));
		this.index = new SessionIndex(join(runtime.dataDir, "sessions", "index.json"));
		this.permissions = new PermissionStore(join(runtime.dataDir, "sessions", "permissions.json"));
		this.shares = new ShareGuard(new ShareStore(join(runtime.dataDir, "shares.json")), {
			workspaceOfSession: (id) => {
				const cwd = this.live.get(id)?.session.cwd ?? this.index.get(id)?.cwd;
				return cwd ? workspaceId(this.worktrees.rootOf(cwd)) : undefined;
			},
			workspaceOfDir: (dir) => workspaceId(this.worktrees.rootOf(dir.trim())),
			modeOf: (id) => this.live.get(id)?.gate.mode,
		});
		void this.center.syncGateway().catch(() => {});
		this.pluginMarket = new PluginMarket({
			dataDir: runtime.dataDir,
			plugins: runtime.plugins,
			center: (method, path, opts) => this.center.market(method, path, opts),
		});
		// Revoked market plugins are switched off on the next check: soon after start, then daily.
		const checkPlugins = () => void this.pluginMarket.check().catch(() => {});
		this.pluginMarketTimers.push(setTimeout(checkPlugins, 30_000), setInterval(checkPlugins, 24 * 60 * 60_000));
		for (const t of this.pluginMarketTimers) t.unref?.();
		this.policies = new PolicyCoordinator({
			settings: () => ({ autoCompaction: this.autoCompaction(), compactPercent: this.compactPercent() }),
			plugins: runtime.plugins,
			emit: (id, e) => this.listener.event(id, e),
		});
		runtime.plugins.onPolicyChanged = () => this.policies.invalidate();
		runtime.plugins.reloadSessions = () => this.reloadSessions();
		runtime.plugins.workspaces = async () => (await this.workspaces.list()).map((w) => ({ id: w.id, path: w.path, name: w.name }));
		// A chat is a coding chat when it works in a registered code project (or a worktree of one).
		runtime.plugins.toolScene = async (cwd) => {
			const root = this.worktrees.rootOf(cwd);
			const id = workspaceId(root);
			const known = (await this.workspaces.list()).some((w) => workspaceId(w.path) === id);
			return known && (await isCodingProject(root)) ? "coding" : "full";
		};
		runtime.plugins.hostProviders.push(goalFocus, workingRules, async (req) => {
			const extras = await this.workspaces.extras(workspaceId(this.worktrees.rootOf(req.cwd)));
			if (!extras.length) return undefined;
			return { static: { sections: { extra_folders: `Additional project folders (the working folder is the primary one; these are also part of the project, read and edit files there by absolute path):
${extras.map((p) => `- ${p}`).join("\n")}` }, guidelines: [] } };
		});
		runtime.plugins.defaultModelFor = (surface) => this.defaultModelFor(surface);
		runtime.plugins.runAgent = (opts) => this.runAgent(opts);
		runtime.plugins.openSession = (opts) => this.openSession(opts);
		runtime.plugins.sessionAccess = (id) => this.sessionAccess(id);
		runtime.plugins.sessionExists = (id) => this.sessionExists(id);
		runtime.plugins.complete = (options) => this.pluginComplete(options);
		runtime.plugins.sessionMessages = (id) => this.live.get(id)?.session.messages() ?? [];
		runtime.plugins.workspaceChats = (cwd) => this.workspaceChats(cwd);
		runtime.plugins.sessionHistory = (id) => this.sessionHistory(id);
		runtime.plugins.onChanged = () => this.listener.pluginsChanged();
		runtime.plugins.notifyPlugin = (name) => this.listener.pluginNotify(name);
		runtime.plugins.publishPlugin = (name, topic, data, opts) => {
				// The main agent's open questions: 问一下 answers them for a goal it is in charge of.
				if (name === CHOICE_PLUGIN && topic === CHOICE_TOPIC && Array.isArray(data)) this.watch.choices(data as ChoicePending[]);
				this.listener.pluginEvent?.(name, topic, data, opts);
			};
	}

	/** PI's model registry (shares auth.json/models.json with the TUI). */
	get modelRuntime(): PiRuntime["modelRuntime"] | undefined {
		return this.pi?.modelRuntime;
	}

	/** The PI runtime, or the error that tells the client to offer installing it. */
	private get needPi(): PiRuntime {
		if (!this.pi) throw new AppError("piNotInstalled");
		return this.pi;
	}

	/** Subscription (OAuth) sign-ins; a finished one changes which models are available, like a gateway change. */
	private get subscriptions(): SubscriptionLogins {
		return this.needPi.subscriptionLogins(() => this.listener.gatewaysChanged());
	}

	static async create(options: BambaoHostOptions): Promise<BambaoHost> {
		const runtime = await bootstrap({ host: "server", dataDir: options.dataDir, cwd: options.cwd, builtinPlugins: options.builtinPlugins });
		let pi: PiRuntime | null = null;
		try {
			// Loaded on demand: the desktop installer does not carry the PI packages, and without them every other runtime still works.
			progress("agent");
			const { PiRuntime } = await import("./agent/pi/pi-runtime.ts");
			pi = await PiRuntime.start({ runtime, cwd: options.cwd ?? process.cwd() });
		} catch (err) {
			if (!isPiMissing(err)) throw err;
			console.warn("[prometheus] PI agent is not installed; only the other agent runtimes are available");
		}
		const host = new BambaoHost(runtime, pi, options);
		// An automatic account switch (a spent plan) changes which models are available: tell the clients.
		pi?.onAccountsChanged(() => host.notifyGatewaysChanged());
		// Separate files with no ordering between them: read them side by side.
		progress("sessions");
		await Promise.all([host.index.load(), host.worktrees.load(), host.permissions.load(), host.shares.store.load(), host.devices.load(), host.unread.load()]);
		pi?.syncGateways();
		void pruneUploads().catch(() => {});
		// Cached device models are registered before the link is up, so reopened sessions still find their model.
		await host.deviceModels?.start().catch((err: unknown) => console.warn(`[prometheus] device models unavailable: ${String(err)}`));
		// Connects only while signed in; signed out it asks nothing of the Center.
		host.deviceHub.start();
		return host;
	}

	async call<M extends RpcMethod>(method: M, params: RpcParams<M>, caller?: Caller): Promise<RpcResult<M>> {
		const handler = (this.handlers as Partial<Record<RpcMethod, unknown>>)[method] as ((p: RpcParams<M>, caller?: Caller) => Promise<RpcResult<M>> | RpcResult<M>) | undefined;
		if (!handler) throw new AppError("notFound", { what: method });
		// A share guest is judged by its grant alone, before (and instead of) any other rule.
		if (isShareIdentity(caller?.identity)) {
			const { grantId } = caller.identity.share;
			this.shares.assertMayCall(grantId, method, params);
			await this.reopen(method, params);
			const result = await handler(params ?? ({} as RpcParams<M>), caller);
			return this.shares.filterResult(grantId, method, result) as RpcResult<M>;
		}
		await this.reopen(method, params);
		return handler(params ?? ({} as RpcParams<M>), caller);
	}

	private async reopen(method: RpcMethod, params: unknown): Promise<void> {
		if (!REOPENS.has(method)) return;
		const { sessionId } = (params ?? {}) as { sessionId?: unknown };
		// Only when it is gone: an open chat takes the call at once, in the order it was made.
		if (typeof sessionId === "string" && !this.live.has(sessionId)) await this.open(sessionId);
	}

	/** My devices belong to the machine's own user: a share guest may never see or steer them. */
	private ownerOnly(method: string, caller: Caller | undefined): void {
		if (isShareIdentity(caller?.identity)) throw new AppError("shareForbidden", { method });
	}

	/** The file a `file.link` ticket stands for (consumed by the HTTP download route). */
	takeDownload(id: string) {
		return takeTicket(id);
	}

	/** Whether `id` (from `panel.link`) still lets a plugin panel page load without the login cookie. */
	panelTicketValid(id: string | null | undefined): boolean {
		return panelTicketValid(id);
	}

	/** frpc parameters for the signed-in account's fixed public address. */
	tunnelConfig(): ReturnType<CenterService["tunnelConfig"]> {
		return this.center.tunnelConfig();
	}

	async dispose(): Promise<void> {
		this.deviceModels?.stop();
		this.stopPiServe?.();
		this.deviceHub.stop();
		this.center.dispose();
		for (const t of this.pluginMarketTimers) clearInterval(t);
		this.goals.dispose();
		this.watch.dispose();
		this.pi?.disposeSubscriptions();
		this.devices.dispose();
		for (const [id] of this.live) await this.closeSession(id);
		for (const rt of [...this.externalRuntimes.values(), ...this.retiredRuntimes.splice(0)]) await rt.dispose?.().catch(() => undefined);
		this.externalRuntimes.clear();
		if (this.externalServices) {
			const services = await this.externalServices.catch(() => undefined);
			await services?.bus.stop();
			await services?.relay.stop();
		}
		await this.index.flush();
		await this.shares.store.flush();
		await this.runtime.dispose();
	}

	// ---------- agent runtimes ----------

	/** The tool bus and gateway relay start the first time a non-PI runtime is used. */
	private servicesFor(): Promise<RuntimeServices> {
		this.externalServices ??= (async () => {
			const bus = new ToolBus();
			const traffic = this.runtime.plugins.trafficHooks();
			const relay = new GatewayRelay({
				onRequest: (info, body) => (traffic.request ? traffic.request(info, body) : body),
				onResponse: (info, head) => traffic.response?.(info, head),
				log: { warn: (m) => console.warn(m) },
			});
			await bus.start();
			await relay.start();
			return {
				bus,
				relay,
				plugins: this.runtime.plugins,
				gateway: (id) => this.gatewayById(id),
				dataDir: this.runtime.dataDir,
				log: { info: (m) => console.info(m), warn: (m) => console.warn(m) },
			} satisfies RuntimeServices;
		})();
		return this.externalServices;
	}

	/** The tool bus, started on first use. Web access opens its endpoint here. */
	async toolBus(): Promise<ToolBus> {
		return (await this.servicesFor()).bus;
	}

	/** The agent profile behind an id; built-ins have none unless the user configured an override. */
	private profileOf(id: string): AgentProfile | undefined {
		return this.runtime.config.agents().find((a) => a.id === id);
	}

	/** Runtime for a kind and, for custom agents, the profile whose executable and environment it uses. Profiles are read per use, so edits reach new sessions. */
	/** The agents of every added device, for the agent menu; a device that cannot be reached still shows, as offline. */
	private async deviceAgents(): Promise<RuntimeInfo[]> {
		const all = await Promise.all(
			this.devices.list().map(async (d): Promise<RuntimeInfo[]> => {
				const { state, agents } = await this.devices.agentsOf(d.id);
				const device = infoOf(d, state);
				if (state === "offline") return [{ id: deviceAgentId(d.id, "claude-code"), name: "Claude Code", kind: "claude-code", health: { available: false, reason: "offline" }, capabilities: CAPABILITIES["claude-code"], device }];
				return agents.map((a) => ({ ...a, id: deviceAgentId(d.id, a.id), device }));
			}),
		);
		return all.flat();
	}

	private async runtimeFor(kind: RuntimeKind, agent?: string): Promise<AgentRuntime> {
		if (kind === "pi") return this.needPi;
		const key = agent ?? kind;
		let rt = this.externalRuntimes.get(key);
		if (rt) return rt;
		const device = parseDeviceAgent(agent);
		if (device) {
			rt = new RemoteAgentRuntime({ devices: this.devices, lender: () => this.peers, deviceId: device.deviceId, agentId: device.agentId, kind });
			this.externalRuntimes.set(key, rt);
			return rt;
		}
		// Which CLI runs: the executable the profile names, else the first one on PATH (the folder of one-click installs
		// is last on it, so who installed it does not matter), and for Claude Code the SDK's own when there is none.
		// Claude Code and Codex are resolved here because their runtimes would otherwise use the SDK's bundled CLI or
		// look at the server's own PATH.
		const executable = () => this.profileOf(key)?.executable || (kind === "claude-code" || kind === "codex" ? agentEntry(this.runtime.dataDir, kind, { ...process.env, ...(this.profileOf(key)?.env ?? {}) }) : undefined) || undefined;
		const env = () => withAgentBin(this.runtime.dataDir, { ...process.env, ...(this.profileOf(key)?.env ?? {}) }) as Record<string, string>;
		switch (kind) {
			case "claude-code":
				rt = new ClaudeCodeRuntime(() => this.servicesFor(), executable, env, (exe) => cliVersion(exe));
				break;
			case "opencode":
				rt = new OpenCodeRuntime(() => this.servicesFor(), executable, env, () => this.profileOf(key)?.server);
				break;
			case "acp":
				rt = new AcpRuntime(() => this.servicesFor(), () => {
					const profile = this.profileOf(key);
					const preset = agentPreset(key);
					return { id: key, name: profile?.name || preset?.name || key, command: profile?.executable || preset?.command || "", args: profile?.args ?? preset?.args ?? [], ...(preset?.minVersion ? { minVersion: preset.minVersion } : {}), ...(preset?.updateHint ? { updateHint: preset.updateHint } : {}), env: env() };
				});
				break;
			default:
				rt = new CodexRuntime(() => this.servicesFor(), executable, env);
		}
		this.externalRuntimes.set(key, rt);
		return rt;
	}

	/** Display name of the agent behind a session, for handoffs. */
	private agentName(kind: RuntimeKind, agent?: string): string {
		if (kind === "pi") return "PI";
		const id = agent ?? kind;
		return this.profileOf(id)?.name || agentPreset(id)?.name || KIND_LABEL[kind];
	}

	/**
	 * Which npm package (by AGENT_PACKAGES key) provides an agent's CLI: its own id for built-ins and ACP presets, the
	 * kind for custom agents built on Claude Code, Codex or OpenCode. Accepts an agent id or, as older clients send, a kind.
	 */
	private packageAgent(idOrKind: string | undefined): string {
		if (!idOrKind || idOrKind === "pi") throw new AppError("unknownRuntime", { runtime: String(idOrKind) });
		if (AGENT_PACKAGES[idOrKind]) return idOrKind;
		const kind = this.profileOf(idOrKind)?.kind;
		if (kind && kind !== "acp" && AGENT_PACKAGES[kind]) return kind;
		throw new AppError("unknownRuntime", { runtime: idOrKind });
	}

	/** The running CLI of an agent against the newest published version. */
	private async updateInfo(agent: AgentProfile, refresh: boolean): Promise<AgentUpdateInfo> {
		const base = { id: agent.id, updateAvailable: false } as const;
		if (agent.kind === "opencode" && agent.server?.url) return { ...base, source: "server", reason: "server" };
		if (agent.executable) return { ...base, source: "custom", reason: "custom" };
		let pkgAgent: string;
		try {
			pkgAgent = this.packageAgent(agent.id);
		} catch {
			return { ...base, source: "path", reason: "noPackage" };
		}
		const dataDir = this.runtime.dataDir;
		let source: AgentUpdateInfo["source"];
		let current: string | undefined;
		let canUpdate = true;
		const running = agentEntry(dataDir, pkgAgent, { ...process.env, ...(agent.env ?? {}) });
		if (running) {
			// Whatever is found first on PATH runs. Only a copy in Bambao's own folder can be replaced from here.
			source = isManaged(dataDir, running) ? "bambao" : "path";
			canUpdate = npmPrefixOf(pkgAgent, running) !== undefined;
			current = await cliVersion(running);
		} else if (agent.kind === "claude-code") {
			// The desktop installer ships without the SDK's binary; Claude Code is then simply not installed yet.
			if (!bundledClaudeBinary()) return { ...base, source: "missing", reason: "missing" };
			source = "bundled";
			current = bundledClaudeVersion();
		} else {
			return { ...base, source: "missing", reason: "missing" };
		}
		try {
			const latest = await latestVersion(pkgAgent, refresh);
			return { ...base, source, canUpdate, ...(current ? { current } : {}), latest, updateAvailable: !current || compareVersions(latest, current) > 0 };
		} catch (err) {
			return { ...base, source, ...(current ? { current } : {}), error: err instanceof Error ? err.message.split("\n")[0] : String(err) };
		}
	}

	/** Drops the cached runtime of an agent; it is disposed with the host (live chats may still use it). */
	private retireRuntime(id: string): void {
		const rt = this.externalRuntimes.get(id);
		if (!rt) return;
		this.externalRuntimes.delete(id);
		if (rt.dispose) this.retiredRuntimes.push(rt);
	}

	/** Where a chosen model's traffic goes: a Bambao gateway when the model's provider is one, else the agent's own login. */
	/** Other devices' models as gateways of this machine (the relay forwards to them). */
	private deviceGateways(): RelayGateway[] {
		const models = this.deviceModels;
		if (!models) return [];
		const hub = this.deviceHub;
		return deviceGateways(models.specs(), {
			status: (id) => models.status(id),
			request: (id, method, params, options) => hub.request(id, method, params, options),
			resetSession: (id) => hub.resetSession(id),
		});
	}

	private gatewayById(id: string): RelayGateway | undefined {
		return this.runtime.config.gateways().find((g) => g.id === id) ?? (isDeviceProvider(id) ? this.deviceGateways().find((g) => g.id === id) : undefined);
	}

	/** Marks a model of another device, so the picker groups it under that device like PI's. */
	private withDevice(model: ModelInfo, devices: RelayGateway[]): ModelInfo {
		const gateway = devices.find((g) => g.id === model.provider);
		if (!gateway) return model;
		const id = deviceIdOf(gateway.id) ?? "";
		return { ...model, credential: gateway.credentials?.get(model.id) ?? "apiKey", device: { id, name: gateway.name, online: this.deviceModels?.online(id) ?? false } };
	}

	private gatewayFromModel(model: ModelRef | undefined, fallback?: GatewayChoice): GatewayChoice {
		if (model) {
			const g = this.gatewayById(model.provider);
			if (g) return { mode: "bambao", gatewayId: g.id, model };
			return { mode: "native" };
		}
		return fallback ?? { mode: "native" };
	}

	/** Built-in agents (with the user's overrides) followed by custom ones. */
	private agentList(): AgentProfile[] {
		const stored = this.runtime.config.agents();
		const builtin = BUILTIN_AGENTS.map((b): AgentProfile => stored.find((a) => a.id === b.id) ?? { id: b.id, name: b.name, kind: b.kind, ...(b.args ? { args: [...b.args] } : {}), enabled: true, builtin: true });
		return [...builtin, ...stored.filter((a) => !BUILTIN_IDS.includes(a.id))];
	}

	private syncIndex(id: string, live: LiveSession): void {
		const ref = live.session.ref();
		if (ref.runtime === "pi") return;
		const state = live.session.snapshotState();
		this.index.patch(id, { name: state.name, modified: new Date().toISOString(), messageCount: state.messages.length, firstMessage: titleWithoutNote(firstUserText(state.messages)).slice(0, 200) });
	}

	/** A chat gets a written title once: before its first message, and only if nobody named it. */
	private needsTitle(sessionId: string): boolean {
		const live = this.live.get(sessionId);
		if (!live || this.titling.has(sessionId)) return false;
		const state = live.session.snapshotState();
		return !state.name?.trim() && !state.messages.some((m) => m.role === "user");
	}

	/** The chat's own model when it can be called directly, else the first model of a configured gateway. */
	private titleModel(live: LiveSession) {
		return this.directModel(live)?.model;
	}

	/** A model the host can call itself: `preferred` first, then the chat's own, then the first model of each gateway. */
	private directModel(live: LiveSession | undefined, preferred?: ModelRef) {
		const pi = this.pi;
		if (!pi) return undefined;
		const own = live?.session.snapshotState().model;
		const gateways = this.runtime.config.gateways().flatMap((g) => (g.models[0] ? [{ provider: g.id, id: g.models[0].id }] : []));
		const candidates = [...(preferred ? [preferred] : []), ...(own ? [own] : []), ...gateways];
		for (const c of candidates) {
			const model = pi.getModel(c.provider, c.id);
			if (model) return { ref: { provider: c.provider, id: c.id }, model };
		}
		return undefined;
	}

	/** A tool-less call for a plugin: the model it names, else the Bambao platform's; never the chat's own. */
	private async pluginComplete(options: CompleteOptions): Promise<string> {
		const pi = this.pi;
		if (!pi) throw new AppError("pluginModelUnavailable");
		let ref = options.model;
		if (!ref || ref.provider === BAMBAO_GATEWAY_ID) {
			if (!(await this.center.signedIn())) throw new AppError("centerNotLoggedIn");
			const first = this.runtime.config.gateways().find((g) => g.id === BAMBAO_GATEWAY_ID)?.models[0];
			if (!ref && first) ref = { provider: BAMBAO_GATEWAY_ID, id: first.id };
		}
		const model = ref && pi.getModel(ref.provider, ref.id);
		if (!model) throw new AppError("pluginModelUnavailable");
		const signal = options.signal ?? AbortSignal.timeout(PLUGIN_COMPLETE_TIMEOUT_MS);
		const reply = await pi.completeSimple(model, { systemPrompt: options.system, messages: [{ role: "user", content: options.prompt, timestamp: Date.now() }] }, { signal });
		if (reply.stopReason === "error") throw new Error(reply.errorMessage ?? "model request failed");
		return reply.content.map((c) => (c.type === "text" ? c.text : "")).join("");
	}

	/** Parallel answers being written, per conversation: bounded so a chatty agent cannot pile up model calls. */
	private readonly replying = new Map<string, number>();

	private async parallelReply<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
		const n = this.replying.get(sessionId) ?? 0;
		if (n >= MAX_PARALLEL_REPLIES) throw new Error("已经有几个问题在等回答，稍后再问");
		this.replying.set(sessionId, n + 1);
		try {
			return await work();
		} finally {
			const left = (this.replying.get(sessionId) ?? 1) - 1;
			if (left > 0) this.replying.set(sessionId, left);
			else this.replying.delete(sessionId);
		}
	}

	/**
	 * Answers another agent's question as the main agent, in parallel: it reads the conversation as it is and makes one model
	 * call of its own. The main run is never prompted, steered, queued on or aborted, so a busy main agent answers without
	 * losing a step.
	 */
	private replyForMain(sessionId: string, question: string, from: string, signal: AbortSignal): Promise<string> {
		return this.parallelReply(sessionId, async () => {
			const live = this.require(sessionId);
			const model = this.askModel(sessionId, this.defaultModelFor("ask"));
			if (!model) throw new Error("现在没有可以直接调用的模型，没法并行回答。");
			return replyAsMain({ model, messages: live.session.messages(), busy: live.session.isStreaming, from, question, signal });
		});
	}

	/** Hands a message the user approved in the side thread to the main agent or a subagent. */
	private async deliverFromAsk(sessionId: string, to: AskTarget, text: string): Promise<void> {
		const live = this.require(sessionId);
		if (to.kind === "subagent") return live.subagents.tell(to.id, text, "user");
		// Running: slip it into the turn in progress; idle: it starts a turn. The prefix shows where it came from.
		await this.prompt(sessionId, `${ASK_RELAY_PREFIX}\n${text}`, undefined, live.session.isStreaming ? "steer" : undefined);
	}

	/** 问一下: a model call for the side thread; its tools (when given) come from the service's own loop. */
	private askModel(sessionId: string, preferred?: ModelRef): AskModel | undefined {
		const found = this.directModel(this.live.get(sessionId), preferred);
		const pi = this.pi;
		if (!found || !pi) return undefined;
		return {
			ref: found.ref,
			contextWindow: found.model.contextWindow,
			thinkingLevels: pi.thinkingLevels(found.model),
			stream: (context, signal, reasoning) => pi.streamSimple(found.model, { systemPrompt: context.systemPrompt, messages: context.messages as never, ...(context.tools ? { tools: context.tools as never } : {}) }, { signal, ...(reasoning ? { reasoning } : {}) }),
		};
	}

	/** Runs beside the first turn; on any failure the chat keeps the cut-off first message as its title. */
	private async autoTitle(sessionId: string, firstMessage: string): Promise<void> {
		const live = this.live.get(sessionId);
		const model = live && this.titleModel(live);
		if (!live || !model || !firstMessage.trim() || !this.pi) return;
		this.titling.add(sessionId);
		try {
			const reply = await this.pi.completeSimple(model, titleRequest(splitReferenceNote(firstMessage).text || firstMessage), { signal: AbortSignal.timeout(TITLE_TIMEOUT_MS) });
			if (reply.stopReason === "error") throw new Error(reply.errorMessage ?? "title request failed");
			const title = cleanTitle(reply.content.map((c) => (c.type === "text" ? c.text : "")).join(""));
			// The user may have renamed the chat, or closed it, while the title was being written.
			const current = this.live.get(sessionId);
			if (!title || current !== live || current.session.snapshotState().name?.trim()) return;
			current.session.setName(title);
			this.listener.sessionsChanged();
		} catch (err) {
			console.warn(`[prometheus] session title not generated: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			this.titling.delete(sessionId);
		}
	}

	/**
	 * Suggested next messages for the chat. A separate tool-less call on a trimmed copy of the latest messages: nothing is
	 * written to the session, so its history, context and prompt cache stay as they were. Any failure means "no
	 * suggestions"; the composer simply shows nothing.
	 */
	private async suggestReplies(sessionId: string): Promise<{ replies: ReplySuggestion[] }> {
		const none = { replies: [] };
		if (this.runtime.config.get().disabledPlugins.includes(SUGGESTIONS_PLUGIN) || !this.pi) return none;
		const live = await this.open(sessionId);
		const request = suggestRequest(live.session.snapshotState().messages);
		const model = request && this.directModel(live)?.model;
		if (!request || !model) return none;
		try {
			const reply = await this.pi.completeSimple(model, request, { signal: AbortSignal.timeout(SUGGEST_TIMEOUT_MS) });
			if (reply.stopReason === "error") throw new Error(reply.errorMessage ?? "suggestion request failed");
			return { replies: parseSuggestions(reply.content.map((c) => (c.type === "text" ? c.text : "")).join("")) };
		} catch (err) {
			console.warn(`[prometheus] reply suggestions not generated: ${err instanceof Error ? err.message : String(err)}`);
			return none;
		}
	}

	private async createExternal(kind: RuntimeKind, agent: string | undefined, dir: string, gateway: GatewayChoice | undefined, seed?: ChatMessage[], peer?: PeerAccess, model?: ModelRef): Promise<LiveSession> {
		const rt = await this.runtimeFor(kind, agent);
		const choice: GatewayChoice = gateway ?? { mode: "native" };
		const live = await this.attach((init) => rt.create({ ...init, cwd: normalizeDir(dir), ...(seed ? { history: seed } : {}), ...(model ? { model } : {}) }), choice, peer, kind);
		const now = new Date().toISOString();
		const ref = live.session.ref();
		this.index.upsert({ id: ref.id, runtime: kind, nativeId: ref.nativeId, cwd: normalizeDir(dir), created: now, modified: now, messageCount: 0, firstMessage: "", gateway: choice, ...(agent && agent !== kind ? { agent } : {}), ...(seed ? { seed } : {}), ...(peer ? { peer: { name: peer.name } } : {}) });
		return live;
	}

	/**
	 * Starts a chat in `dir` that receives the conversation of an open one as context. With `move` the old chat's checkout
	 * and goal go along and it is deleted; without, it stays as it was.
	 */
	private async carryOver(sessionId: string, source: LiveSession, to: { kind: RuntimeKind; agent: string | undefined; dir: string; gateway: GatewayChoice | undefined; move: boolean }): Promise<LiveSession> {
		const { kind, dir, move } = to;
		const state = source.session.snapshotState();
		const from = source.session.ref().runtime;
		const seed = state.messages.slice(-SEED_MESSAGES);
		const live = kind !== "pi" ? await this.createExternal(kind, to.agent, dir, to.gateway, seed) : await this.attach((init) => this.needPi.create({ ...init, cwd: normalizeDir(dir), history: seed }));
		if (move) {
			// The checkout moves to the new chat; releasing it with the old one would delete it.
			await this.worktrees.move(sessionId, live.session.id);
			this.guardWorktree(live, live.session.id);
		}
		if (state.name) live.session.setName(state.name);
		live.gate.setMode(source.gate.mode);
		const handoff = buildHandoff(state.messages, this.agentName(from, this.index.get(sessionId)?.agent));
		// PI carries the history itself; the others get the transcript as hidden first-turn context.
		if (handoff && kind !== "pi") live.handoff = handoff;
		if (move) {
			// A goal in progress carries on with the new agent.
			this.goals.move(sessionId, live.session.id);
			this.watch.move(sessionId, live.session.id);
			await this.deleteSession(sessionId);
		}
		return live;
	}

	/** Moves or copies a chat into another workspace; returns the id of the chat that is now there. */
	private async transferSession(sessionId: string, cwd: string, move: boolean): Promise<string> {
		const dir = normalizeDir(cwd);
		if (!(await this.workspaces.list()).some((w) => workspaceId(w.path) === workspaceId(dir))) throw new AppError("workspaceNotFound", { id: cwd });
		if (!existsSync(dir)) throw new AppError("dirNotFound", { dir });
		const entry = this.index.get(sessionId);
		if (entry?.peer) throw new AppError("notSupported");
		const source = this.live.get(sessionId);
		if (source?.session.isStreaming) throw new AppError("sessionRunning");
		if (move && this.worktrees.get(sessionId)) throw new AppError("worktreeSessionMove");
		const permission = this.permissions.get(sessionId);
		const handoff = source?.handoff;
		const now = new Date().toISOString();
		let id = sessionId;
		if (!entry || entry.runtime === "pi") {
			const path = source?.session.ref().path ?? (await this.resolvePath(sessionId));
			// PI writes the file with the first message: a chat nobody spoke in has nothing to carry.
			if (!existsSync(path)) throw new AppError("sessionNotFound", { id: sessionId });
			if (move) await this.closeSession(sessionId);
			const next = await this.needPi.transferNative({ id: sessionId, path, cwd: dir, move });
			this.paths.set(next.id, next.path);
			id = next.id;
		} else if (entry.runtime === "claude-code") {
			if (move) await this.closeSession(sessionId);
			const nativeId = move ? entry.nativeId : randomUUID();
			const carried = await transferTranscript({ nativeId: entry.nativeId, fromCwd: entry.cwd, toCwd: dir, newId: nativeId });
			// Without its transcript a chat with history would arrive empty.
			if (!carried && entry.messageCount > (entry.seed?.length ?? 0)) throw new AppError("sessionNotFound", { id: sessionId });
			if (move) {
				this.index.patch(sessionId, { cwd: dir });
			} else {
				id = nativeId;
				this.index.upsert({ ...entry, id, nativeId, cwd: dir, created: now, modified: now });
			}
			// Context still waiting for the first turn lives only in memory, so it is handed to the chat in the new folder.
			if (handoff) (await this.open(id)).handoff = handoff;
		} else {
			const from = await this.open(sessionId);
			const live = await this.carryOver(sessionId, from, { kind: entry.runtime, agent: entry.agent, dir, gateway: entry.gateway, move });
			id = live.session.id;
			// Until its first turn the new chat has no messages of its own to be listed by.
			this.index.patch(id, { firstMessage: entry.firstMessage, messageCount: entry.messageCount });
		}
		if (!move && permission) this.permissions.set(id, permission);
		this.listener.sessionsChanged();
		return id;
	}

	// ---------- gateways ----------

	private readonly catalogs = new Map<string, { at: number; catalog: ModelCatalog }>();

	// ---------- sessions ----------

	private async reloadSessions(): Promise<void> {
		// Skills, MCP servers or plugins changed: live external chats need a fresh launch policy too.
		this.policies.invalidate();
		this.pi?.invalidateDiscovery();
		await Promise.all(
			[...this.live.entries()].map(async ([id, live]) => {
				if (live.session.isStreaming) {
					this.pendingReload.add(id);
					return;
				}
				await this.reloadOne(id, live);
			}),
		);
	}

	private async reloadOne(id: string, live: LiveSession): Promise<void> {
		this.pendingReload.delete(id);
		try {
			await live.session.refreshTools();
		} catch (err) {
			live.bridge.context().notify(encodeError(new AppError("reloadFailed", { error: err instanceof Error ? err.message : String(err) })), "error");
		}
	}

	/** Builds the per-session Bambao services, starts the session through `start`, and registers it as live. */
	private async attach(start: (init: ResumeInit) => Promise<RuntimeSession>, gateway?: GatewayChoice, peer?: PeerAccess, kind: RuntimeKind = "pi"): Promise<LiveSession> {
		const gate = new PermissionGate();
		let session: RuntimeSession | undefined;
		let id = "";
		const subagents = new SubagentRuntime({
			store: new AgentStore(this.pi?.agentDir ?? piAgentDir()),
			cwd: () => session?.cwd ?? this.cwd,
			emit: (runs) => this.listener.event(id, { type: "subagents_patch", runs }),
			limits: () => this.subagentCaps(),
			capacity: this.subagentSlots,
			// `ask` on a subagent: one tool-less call with the model the side thread uses.
			// A PI child can ask the main agent a question (tool `ask_parent`); a parallel copy of main answers.
			askParent: (question, from, signal) => this.replyForMain(id, question, from, signal),
			answer: async (system, prompt, signal) => {
				const model = this.askModel(id, this.defaultModelFor("ask"));
				if (!model) throw new Error("现在没有可以直接调用的模型，用 status 看进度摘要。");
				return completeText(model, system, prompt, signal);
			},
			runners: {
				// Reads the chat's model and thinking level lazily: the session does not exist yet.
				pi: this.pi ? this.pi.subagentRunner(() => session) : async () => { throw new AppError("piNotInstalled"); },
				"claude-code": runClaude,
				codex: runCodex,
			},
		});
		const bridge = new UIBridge({
			request: (r) => this.listener.uiRequest(id, r),
			resolved: (rid) => this.listener.uiResolved(id, rid),
		});
		// Non-PI runtimes keep no transcript to read: each settled turn adds the growth of the session's totals to the ledger.
		let seen = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
		let usedModel: { provider: string; model: string } | undefined;
		/** The run in progress has produced an error reply, so it is marked as failed rather than done. */
		let failed = false;
		const recordTurn = (): void => {
			const kind = session?.ref().runtime;
			if (!session || !kind || kind === "pi") return;
			try {
				const u = session.usage();
				const now = { input: u.inputTokens, output: u.outputTokens, cacheRead: u.cacheReadTokens, cacheWrite: u.cacheWriteTokens, cost: u.totalCost };
				// A total that went down (the runtime restarted its counters) restarts the baseline instead of going negative.
				const grew = (k: keyof typeof now): number => (now[k] >= seen[k] ? now[k] - seen[k] : now[k]);
				const delta = { input: grew("input"), output: grew("output"), cacheRead: grew("cacheRead"), cacheWrite: grew("cacheWrite"), cost: grew("cost") };
				seen = now;
				void this.usageLedger.record({ at: Date.now(), session: id, runtime: kind, provider: usedModel?.provider ?? kind, model: usedModel?.model ?? "unknown", ...delta }).catch(() => {});
			} catch {
				// Statistics never interrupt the chat.
			}
		};
		const hooks: SessionHooks = {
			created: (s) => {
				session = s;
				id = s.id;
			},
			event: (e) => {
				this.listener.event(id, e.type === "message_start" || e.type === "message_end" ? { ...e, message: slimMessage(e.message) } : e);
				if (e.type === "message_end") {
					this.reportFailure(id, session, e.message);
					const m = e.message as { role?: string; provider?: string; model?: string; stopReason?: string };
					if (m.role === "assistant" && m.model) usedModel = { provider: m.provider || session?.ref().runtime || "unknown", model: m.model };
					if (m.role === "assistant" && m.stopReason === "error") failed = true;
				}
				// Before the runtime reports sessionsChanged, so the list asked for next already carries the mark.
				if (e.type === "agent_start") {
					failed = false;
					if (this.unread.set(id, null)) this.listener.sessionsChanged();
				} else if (e.type === "agent_settled" && !e.aborted) {
					if (this.unread.set(id, failed ? "error" : "done")) this.listener.sessionsChanged();
				}
				if (e.type === "agent_start") this.runtime.plugins.emitActivity({ sessionId: id, runtime: session?.ref().runtime ?? "pi", kind: "start", at: Date.now() });
				else if (e.type === "tool_execution_start" && !e.parentToolCallId) this.runtime.plugins.emitActivity({ sessionId: id, runtime: session?.ref().runtime ?? "pi", kind: "tool", tool: e.toolName, args: e.args, at: Date.now() });
				if (e.type === "agent_settled") {
					recordTurn();
					this.runtime.plugins.emitSettled({ sessionId: id, runtime: session?.ref().runtime ?? "pi", aborted: e.aborted });
					this.goals.settled(id, e.aborted);
					this.watch.settled(id, e.aborted);
					if (this.worktrees.get(id)) void this.worktrees.checkpoint(id).catch(() => {});
				}
			},
			sessionsChanged: () => {
				const current = this.live.get(id);
				if (current) this.syncIndex(id, current);
				this.listener.sessionsChanged();
			},
			// Compaction replaces the context; clients rebuild their message list from events and would otherwise keep the old one.
			contextReplaced: () => {
				const current = this.live.get(id);
				if (current) this.resetMessages(id, current);
			},
			settled: () => {
				if (!this.pendingReload.has(id)) return;
				const current = this.live.get(id);
				if (current) void this.reloadOne(id, current);
			},
		};
		// Asked by the runtime every time it (re)starts its process; the session may not exist yet on the first call.
		const policy = (sid: string) => this.policies.current(sid, kind, session?.cwd ?? this.index.get(sid)?.cwd ?? this.cwd);
		const started = await start({ permission: gate, ui: bridge, subagents, hooks, policy, ...(gateway ? { gateway } : {}), ...(peer ? { peer } : {}) });
		// PI wires these itself while it builds the session; the other runtimes ask through the same bridge.
		gate.ask ??= (prompt, signal) => bridge.askPermission(prompt, signal);
		gate.onModeChange ??= (mode) => {
			bridge.auto = mode === "auto";
			if (bridge.auto) bridge.autoResolvePending();
			// PI announces this itself; the others change the gate (also when a plan is approved) and the picker must follow.
			this.listener.event(started.id, { type: "permission_mode_changed", mode });
		};
		// Remember every change, so the chat comes back in the same mode when it is opened again.
		const announce = gate.onModeChange;
		gate.onModeChange = (mode) => {
			this.permissions.set(started.id, mode);
			announce?.(mode);
		};
		bridge.auto = gate.mode === "auto";
		const live = { session: started, bridge, gate, subagents };
		this.live.set(started.id, live);
		void this.policies.track(started.id, live);
		const file = started.ref().path;
		if (file) this.paths.set(started.id, file);
		return live;
	}

	private async resolvePath(sessionId: string): Promise<string> {
		let path = this.paths.get(sessionId);
		// The file name carries the id, so a chat opens without listing (and parsing) any other.
		if (!path) {
			path = await this.pi?.findPath(sessionId);
			if (path) this.paths.set(sessionId, path);
		}
		if (!path) {
			await this.listSessions();
			path = this.paths.get(sessionId);
		}
		if (!path) throw new AppError("sessionNotFound", { id: sessionId });
		// PI writes the file with the first message, so a chat that was closed before anyone spoke in it has a remembered
		// path but no file. Opening that path would silently start an unrelated new session in the default folder.
		if (!existsSync(path)) {
			this.paths.delete(sessionId);
			throw new AppError("sessionNotFound", { id: sessionId });
		}
		return path;
	}

	private async open(sessionId: string): Promise<LiveSession> {
		const existing = this.live.get(sessionId);
		if (existing) return existing;
		let pending = this.opening.get(sessionId);
		if (!pending) {
			pending = (async () => {
				// Rebuilding a missing checkout is a convenience: opening the chat never waits on git for long.
				await Promise.race([this.worktrees.ensure(sessionId).catch(() => {}), new Promise<void>((r) => setTimeout(r, WORKTREE_BUDGET_MS).unref())]);
				const live = await this.openFresh(sessionId);
				this.guardWorktree(live, sessionId);
				// Back to the mode it was left in; a chat from before modes were remembered gets the default setting.
				live.gate.setMode(this.permissions.get(sessionId) ?? this.defaultPermission());
				return live;
			})();
			pending.finally(() => this.opening.delete(sessionId)).catch(() => {});
			this.opening.set(sessionId, pending);
		}
		return pending;
	}

	private async openFresh(sessionId: string): Promise<LiveSession> {
		const entry = this.index.get(sessionId);
		if (entry && entry.runtime !== "pi") {
			const rt = await this.runtimeFor(entry.runtime, entry.agent);
			return this.attach((init) => rt.resume({ runtime: entry.runtime, id: entry.id, nativeId: entry.nativeId, cwd: entry.cwd, name: entry.name }, entry.seed ? { ...init, history: entry.seed } : init), entry.gateway, entry.peer ? { name: entry.peer.name } : undefined, entry.runtime);
		}
		const path = await this.resolvePath(sessionId);
		return this.attach((init) => this.needPi.resume({ runtime: "pi", id: sessionId, nativeId: sessionId, path }, init));
	}

	/**
	 * Context usage of an open chat. Some runtimes (Codex, ACP, OpenCode) only learn it from a turn that runs, so a chat
	 * opened from history would read zero: fall back to an estimate from its transcript, marked as one.
	 */
	private async sessionStats(sessionId: string): Promise<SessionStats> {
		const session = this.require(sessionId).session;
		await session.refreshUsage?.();
		const usage = session.usage();
		if (usage.contextTokens > 0) return usage;
		const tokens = estimateTranscript(session.messages());
		if (tokens <= 0) return usage;
		const window = usage.contextWindow > 0 ? usage.contextWindow : DEFAULT_CONTEXT_WINDOW;
		return { ...usage, contextTokens: tokens, contextEstimated: true, contextWindow: window, contextPercent: Math.min(100, (tokens / window) * 100) };
	}

	/** Every subagent run of an open chat, as `session.open` lists them; none for a chat that is not open. */
	subagentsOf(sessionId: string): SubagentRun[] {
		return this.live.get(sessionId)?.subagents.list() ?? [];
	}

	private require(sessionId: string): LiveSession {
		const live = this.live.get(sessionId);
		if (!live) throw new AppError("sessionNotOpen");
		return live;
	}

	/** The file behind a path the user wants to download, if the conversation's folder or an upload/temp folder holds it. */
	/** A share guest only reaches the session's folder: the upload folder holds every chat's attachments. */
	private async downloadable(sessionId: string, path: string, caller?: Caller) {
		const cwd = this.live.get(sessionId)?.session.cwd ?? this.index.get(sessionId)?.cwd;
		if (!cwd) return undefined;
		if (isShareIdentity(caller?.identity)) return resolveDownload(path, cwd, []);
		// A file a reply names in another project the user added is as reachable as in the side viewer.
		const projects = (await this.workspaces.list()).map((w) => w.path);
		const found = await resolveDownload(path, cwd, [...extraRoots(UPLOAD_ROOT), ...projects]);
		if (found) return found;
		// The owner already has a terminal on this machine, so a file the agent wrote elsewhere (an absolute path) is theirs to open too.
		return isAbsolute(path) ? resolveDownload(path, cwd, [dirname(resolve(path))]) : undefined;
	}

	/** Sessions opened by `session.warm` that no one has opened for real yet, oldest first. */
	private warmed: string[] = [];

	/** What the goal loop needs to decide on the next turn. */
	private goalView(sessionId: string): GoalView | undefined {
		const live = this.live.get(sessionId);
		if (!live) return undefined;
		const { session } = live;
		const { queue } = session.snapshotState();
		const messages = session.messages();
		const last = [...messages].reverse().find((m) => m.role === "assistant") as { stopReason?: string; errorMessage?: string } | undefined;
		const failed = last?.stopReason === "error";
		return {
			isStreaming: session.isStreaming,
			queued: queue.steering.length + queue.followUp.length > 0,
			lastReply: session.lastReply(),
			...(failed ? { error: last?.errorMessage || "error" } : {}),
		};
	}

	/** `/goal ...` typed in the chat; null when the text is something else. */
	private async goalCommand(sessionId: string, text: string): Promise<PromptDisposition | null> {
		const command = parseGoalCommand(text);
		if (!command) return null;
		const live = this.require(sessionId);
		switch (command.action) {
			case "set": {
				const idle = !live.session.isStreaming;
				await this.goals.set(sessionId, command.objective, command.maxTurns);
				return idle && live.session.isStreaming ? "started" : "handled";
			}
			case "pause":
				this.goals.pause(sessionId);
				return "handled";
			case "resume":
				await this.goals.resume(sessionId);
				return "handled";
			case "clear":
				this.goals.clear(sessionId);
				return "handled";
			case "show": {
				// Re-announce the goal so every client shows it again; nothing to show tells the user how to set one.
				const goal = this.goals.get(sessionId);
				if (goal) this.listener.event(sessionId, { type: "goal_update", goal });
				else this.listener.uiRequest(sessionId, { id: `goal-${Date.now()}`, method: "notify", message: "/goal <objective> [--max N] · /goal pause · /goal resume · /goal clear", level: "info" });
				return "handled";
			}
		}
	}

	private async closeSession(sessionId: string): Promise<void> {
		this.goals.drop(sessionId);
		this.watch.drop(sessionId);
		const live = this.live.get(sessionId);
		if (!live) return;
		live.bridge.cancelAll();
		if (live.session.isStreaming) await live.session.abort().catch(() => {});
		live.subagents.dispose();
		this.live.delete(sessionId);
		this.policies.untrack(sessionId);
		await live.session.dispose();
	}

	/** Removes a session for good: its live state, transcript, uploads and list entry. */
	private refuseWhileRunning(sessionId: string): void {
		if (this.live.get(sessionId)?.session.isStreaming) throw new AppError("worktreeBusy");
	}

	private worktreeField(sessionId: string): { worktree?: SessionWorktree } {
		const wt = this.worktrees.get(sessionId);
		return wt ? { worktree: wt } : {};
	}

	/** Whether a new chat in `dir` gets its own worktree: the project's override wins, then the global setting and the new-chat switch. */
	private async wantsWorktree(dir: string, asked: boolean | undefined): Promise<boolean> {
		const override = await this.workspaces.override(workspaceId(dir));
		if (override !== "inherit") return override === "on";
		const mode = this.worktreeMode();
		if (mode === "off") return false;
		if (mode === "on") return true;
		return asked ?? this.runtime.config.get().worktreeDefault;
	}

	private worktreeMode(): WorktreeSetting {
		const m = this.runtime.config.get().worktreeMode;
		return m === "off" || m === "on" ? m : "ask";
	}

	private worktreeStrategy(): WorktreeStrategy {
		const m = this.runtime.config.get().worktreeStrategy;
		return m === "merge" || m === "apply" ? m : "squash";
	}

	/** Points a chat's permission gate at its worktree so it cannot write the project folder directly. */
	private guardWorktree(live: LiveSession, sessionId: string): void {
		live.gate.guard = this.worktrees.guardOf(sessionId);
	}

	/**
	 * Makes the chat's own checkout for a new chat, or tells why it works in the project folder instead. Git only ever
	 * helps here: it is never waited for beyond a short budget, never needed (no git, no repository: the chat just starts),
	 * and the remote is not asked more than briefly.
	 */
	private async tryWorktree(dir: string, asked: boolean | undefined): Promise<{ wt?: SessionWorktree; note?: string }> {
		if (!(await this.wantsWorktree(dir, asked))) return {};
		const explicit = asked === true || this.worktreeMode() === "on";
		const job = (async () => {
			if (this.runtime.config.get().worktreeAutoPull) await Promise.race([this.worktrees.pullLatest(dir), new Promise<void>((r) => setTimeout(r, WORKTREE_PULL_MS).unref())]);
			return { wt: await this.worktrees.create(dir) };
		})();
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const slow = new Promise<"slow">((r) => (timer = setTimeout(() => r("slow"), WORKTREE_BUDGET_MS)));
			const r = await Promise.race([job, slow]);
			if (r === "slow") {
				// It may still finish: take the checkout back so no orphan branch is left.
				void job.then((late) => this.worktrees.dispose(late.wt)).catch(() => {});
				return { note: encodeError(new AppError("worktreeFailed", { error: "git is slow here" })) };
			}
			return r;
		} catch (err) {
			void job.catch(() => {});
			// Nothing to explain when the user never asked for a checkout and there is simply no git or no repository.
			if (!explicit && (err instanceof GitMissingError || (err instanceof AppError && err.code === "worktreeNotGit"))) return {};
			return { note: encodeError(err instanceof AppError ? err : new AppError("worktreeFailed", { error: err instanceof Error ? err.message : String(err) })) };
		} finally {
			clearTimeout(timer);
		}
	}

	private async deleteSession(sessionId: string): Promise<void> {
		await this.worktrees.release(sessionId).catch(() => {});
		void removeSessionUploads(sessionId).catch(() => {});
		this.goals.erase(sessionId);
		this.watch.drop(sessionId);
		this.ask.erase(sessionId);
		this.permissions.delete(sessionId);
		this.unread.set(sessionId, null);
		const entry = this.index.get(sessionId);
		if (entry && entry.runtime !== "pi") {
			await this.closeSession(sessionId);
			const rt = await this.runtimeFor(entry.runtime, entry.agent);
			await rt.deleteNative({ runtime: entry.runtime, id: entry.id, nativeId: entry.nativeId }).catch(() => {});
			this.index.delete(sessionId);
			await this.workspaces.setArchived(sessionId, false);
			this.listener.sessionsChanged();
			return;
		}
		const live = this.live.get(sessionId);
		const path = live?.session.ref().path ?? (await this.resolvePath(sessionId).catch(() => undefined));
		await this.closeSession(sessionId);
		if (path && this.pi) await this.pi.deleteNative({ runtime: "pi", id: sessionId, nativeId: sessionId, path });
		this.paths.delete(sessionId);
		await this.workspaces.setArchived(sessionId, false);
		this.listener.sessionsChanged();
	}

	/** Drops chats idle past the recycle window; chats that are open in memory stay. Files are kept, only the listing shrinks. */
	private recycle<T extends { ref: { id: string }; modified: string }>(infos: T[]): T[] {
		const days = this.runtime.config.get().recycleDays;
		if (!(days >= 1)) return infos;
		const cutoff = Date.now() - days * 86_400_000;
		return infos.filter((i) => this.live.has(i.ref.id) || !(Date.parse(i.modified) < cutoff));
	}

	/** `workspaceIds` limits the answer to those workspaces (plus chats that are open); absent lists everything. */
	private async listSessions(workspaceIds?: string[]): Promise<SessionSummary[]> {
		const only = workspaceIds ? new Set(workspaceIds) : undefined;
		const inScope = (cwd: string) => !only || only.has(workspaceId(this.worktrees.rootOf(cwd)));
		// Chats past the recycle window are dropped below anyway, so the scan skips their files instead of parsing them first.
		const days = this.runtime.config.get().recycleDays;
		const keep = new Set<string>();
		// Unread chats are listed like open ones, so a folded project can show it has something to read.
		const unread = new Set(this.unread.ids());
		for (const id of [...this.live.keys(), ...unread]) {
			const path = this.paths.get(id);
			if (path) keep.add(path);
		}
		const all = (await this.pi?.listNative({ ...(days >= 1 ? { since: Date.now() - days * 86_400_000 } : {}), ...(only ? { match: inScope } : {}), keep })) ?? [];
		const infos = this.recycle(all);
		for (const info of infos) if (info.ref.path) this.paths.set(info.ref.id, info.ref.path);
		await this.workspaces.ensure(infos.map((i) => ({ path: this.worktrees.rootOf(i.cwd), modified: i.modified })));
		const archived = await this.workspaces.archived();
		const listed = new Set(infos.map((i) => i.ref.id));
		const now = new Date().toISOString();
		// A first reply still in flight has no session file yet, so list it from memory.
		const unsaved: SessionSummary[] = [];
		for (const [id, live] of this.live) {
			// Other agents' conversations are listed from the index below; listing them here too showed the same id twice.
			if (listed.has(id) || !live.session.isStreaming || live.session.ref().runtime !== "pi" || this.index.get(id)) continue;
			const state = live.session.snapshotState();
			unsaved.push({
				id,
				name: state.name,
				cwd: state.cwd,
				created: now,
				modified: now,
				messageCount: state.messages.length,
				firstMessage: titleWithoutNote(firstUserText(state.messages)).slice(0, 200),
				live: true,
				running: true,
				archived: false,
				workspaceId: workspaceId(this.worktrees.rootOf(state.cwd)),
				...this.worktreeField(id),
			});
		}
		const external: SessionSummary[] = [];
		for (const e of this.index.list()) {
			if (e.runtime === "pi") continue;
			const live = this.live.get(e.id);
			if (!live && !unread.has(e.id) && !inScope(e.cwd)) continue;
			if (!live && this.recycle([{ ref: { id: e.id }, modified: e.modified }]).length === 0) continue;
			external.push({
				id: e.id,
				name: e.name,
				cwd: e.cwd,
				created: e.created,
				modified: e.modified,
				messageCount: e.messageCount,
				firstMessage: titleWithoutNote(e.firstMessage).slice(0, 200),
				live: Boolean(live),
				running: live?.session.isStreaming ?? false,
				archived: archived.has(e.id),
				workspaceId: e.cwd ? workspaceId(this.worktrees.rootOf(e.cwd)) : "",
				...this.worktreeField(e.id),
				runtime: e.runtime,
				...(e.agent ? { agent: e.agent } : {}),
			});
		}
		await this.workspaces.ensure(external.map((e) => ({ path: this.worktrees.rootOf(e.cwd), modified: e.modified })));
		const marked = (s: SessionSummary): SessionSummary => {
			const mark = this.unread.get(s.id);
			return mark ? { ...s, unread: mark } : s;
		};
		return [...external, ...infos
			.map((info) => ({
				id: info.ref.id,
				name: info.name,
				cwd: info.cwd,
				created: info.created,
				modified: info.modified,
				messageCount: info.messageCount,
				firstMessage: titleWithoutNote(imageOnlyTitle(info.firstMessage, info.messageCount)).slice(0, 200),
				live: this.live.has(info.ref.id),
				running: this.live.get(info.ref.id)?.session.isStreaming ?? false,
				archived: archived.has(info.ref.id),
				workspaceId: info.cwd ? workspaceId(this.worktrees.rootOf(info.cwd)) : "",
				...this.worktreeField(info.ref.id),
			})), ...unsaved]
			.map(marked)
			.sort((a, b) => b.modified.localeCompare(a.modified));
	}

	/** Saved chats of the workspace `cwd` belongs to, for reading across chats. Chats on behalf of a peer stay private. */
	private async workspaceChats(cwd: string): Promise<WorkspaceChat[]> {
		const scope = workspaceId(this.worktrees.rootOf(cwd));
		return (await this.listSessions([scope]))
			.filter((s) => s.workspaceId === scope && s.messageCount > 0 && !this.index.get(s.id)?.peer)
			.map((s) => ({ id: s.id, title: s.name?.trim() || s.firstMessage.replace(/\s+/g, " ").trim().slice(0, 80) || s.id, modified: s.modified, messageCount: s.messageCount, running: s.running }));
	}

	/** The whole conversation of a chat. PI and Claude Code are read from their files; others have to be opened. */
	private async sessionHistory(sessionId: string): Promise<ChatMessage[]> {
		const entry = this.index.get(sessionId);
		// A resumed Claude Code chat only holds what follows its last compaction, so its file is read either way.
		if (entry?.runtime === "claude-code") return [...(entry.seed ?? []), ...(await readClaudeHistory(entry.nativeId, entry.cwd))];
		const live = this.live.get(sessionId);
		if (live) return live.session.snapshotState().messages;
		if (!entry || entry.runtime === "pi") {
			// Loaded on demand: the server has to start without the PI packages.
			const { readPiHistory } = await import("./agent/pi/pi-session.ts");
			return readPiHistory(await this.resolvePath(sessionId));
		}
		return (await this.open(sessionId)).session.snapshotState().messages;
	}

	private gatewayOf(ref: { id: string; runtime: RuntimeKind }): GatewayChoice | undefined {
		return ref.runtime === "pi" ? undefined : this.index.get(ref.id)?.gateway;
	}

	private snapshot(live: LiveSession, tail?: number): SessionSnapshot {
		const s = live.session.snapshotState();
		const page = tailPage(s.messages, s.messages.length, turnsWanted(tail, OPEN_TURNS));
		return {
			id: s.id,
			name: s.name,
			cwd: s.cwd,
			workspaceId: workspaceId(this.worktrees.rootOf(s.cwd)),
			...this.worktreeField(s.id),
			messages: page.messages,
			...(page.offset > 0 ? { messageOffset: page.offset } : {}),
			model: s.model,
			thinkingLevel: s.thinkingLevel,
			availableThinkingLevels: s.availableThinkingLevels,
			permissionMode: live.gate.mode,
			isStreaming: s.isStreaming,
			queue: s.queue,
			pendingUI: live.bridge.pendingRequests(),
			statuses: Object.fromEntries(live.bridge.statuses),
			widgets: Object.fromEntries(live.bridge.widgets),
			subagents: live.subagents.list(),
			runtime: live.session.ref().runtime,
			capabilities: live.session.capabilities,
			...(this.gatewayOf(live.session.ref()) ? { gateway: this.gatewayOf(live.session.ref()) } : {}),
			...(this.index.get(s.id)?.agent ? { agent: this.index.get(s.id)?.agent } : {}),
			...(this.goals.get(s.id) ? { goal: this.goals.get(s.id) } : {}),
			contextMode: live.session.contextMode?.() ?? "auto",
		};
	}

	/** What a session may hand on to a delegated run (see AgentRunOptions.parentSessionId). */
	private sessionAccess(sessionId: string): RunAccess {
		const live = this.live.get(sessionId);
		return ceilingFor(live ? { unattended: live.gate.unattended, mode: live.gate.mode } : undefined);
	}

	private async sessionExists(sessionId: string): Promise<boolean> {
		if (this.live.has(sessionId) || this.index.get(sessionId)) return true;
		return this.resolvePath(sessionId).then(() => true, () => false);
	}

	/** A saved chat the user can open, as if they had pressed "new chat"; the optional first message runs in the background. */
	private async openSession(options: OpenSessionOptions): Promise<{ sessionId: string }> {
		const dir = options.cwd?.trim();
		if (!dir || !existsSync(dir) || !statSync(dir).isDirectory()) throw new AppError("workdirNotFound", { dir });
		await this.workspaces.add(dir, options.workspaceName?.trim() || undefined);
		const live = await this.attach((init) => this.needPi.create({ ...init, cwd: normalizeDir(dir) }));
		if (options.name?.trim()) live.session.setName(options.name.trim());
		if (options.model) await live.session.setModel(options.model);
		this.listener.sessionsChanged();
		const id = live.session.id;
		if (options.prompt?.trim()) void this.prompt(id, options.prompt, undefined, undefined).catch(() => {});
		return { sessionId: id };
	}

	/**
	 * Runs the agent to completion with no user present (automations, delegations), in a new saved session, or in
	 * an existing idle one. Nothing is ever asked: whatever `access` does not cover is refused, so the run cannot hang.
	 */
	private async runAgent(options: AgentRunOptions): Promise<AgentRunResult> {
		const access = options.parentSessionId === undefined ? options.access : clampAccess(options.access, this.sessionAccess(options.parentSessionId));
		let live: LiveSession;
		let resumed = false;
		if (options.sessionId) {
			live = await this.open(options.sessionId);
			if (live.session.isStreaming) throw new AppError("generic");
			resumed = true;
		} else {
			const dir = options.cwd?.trim();
			if (!dir || !existsSync(dir) || !statSync(dir).isDirectory()) throw new AppError("workdirNotFound", { dir });
			await this.workspaces.add(dir);
			live = options.runtime && options.runtime !== "pi" ? await this.createExternal(options.runtime, undefined, dir, undefined) : await this.attach((init) => this.needPi.create({ ...init, cwd: normalizeDir(dir) }));
		}
		const { session, bridge, gate } = live;
		const id = session.id;
		const before = { unattended: gate.unattended, unattendedAllow: gate.unattendedAllow, headless: bridge.headless };
		gate.unattended = access;
		gate.unattendedAllow = options.allowTools?.length ? options.allowTools : undefined;
		bridge.headless = true;
		gate.takeBlocked(); // refusals are reported per run
		if (!resumed && options.name?.trim()) session.setName(options.name.trim());
		try {
			options.onStart?.(id);
		} catch {
			// a recording hook must never break the run
		}
		this.listener.sessionsChanged();

		const names = new Map<string, string>();
		const unsubscribe = options.onEvent
			? session.subscribe((e) => {
					try {
						if (e.type === "message_update" && e.delta.type === "text_delta") options.onEvent?.({ type: "text_delta", text: e.delta.delta });
						else if (e.type === "tool_execution_start" && !e.parentToolCallId) {
							names.set(e.toolCallId, e.toolName);
							options.onEvent?.({ type: "tool_start", name: e.toolName });
						} else if (e.type === "tool_execution_end" && !e.parentToolCallId) options.onEvent?.({ type: "tool_end", name: names.get(e.toolCallId) ?? e.toolName, isError: e.isError });
					} catch {
						// a progress listener must never break the run
					}
				})
			: undefined;
		const stop = () => void session.abort().catch(() => {});
		const timeout = setTimeout(stop, options.timeoutMs ?? 30 * 60_000);
		options.signal?.addEventListener("abort", stop, { once: true });
		try {
			if (options.model) await session.setModel(options.model);
			if (options.thinking && session.snapshotState().availableThinkingLevels.includes(options.thinking)) await session.setThinking(options.thinking);
			const seen = session.messages().length;
			await session.run({ text: options.prompt });
			const messages = session.messages();
			const fresh = messages.slice(seen);
			const aborted = options.signal?.aborted || fresh.some((m) => (m as unknown as { stopReason?: string }).stopReason === "aborted");
			const last = messages[messages.length - 1] as unknown as { stopReason?: string; errorMessage?: string } | undefined;
			const blocked = gate.takeBlocked();
			const refused = blocked.length ? { blocked } : {};
			if (aborted) return { sessionId: id, status: "aborted", access, text: session.lastReply(), error: encodeError(new AppError("aborted")), ...refused };
			if (last?.stopReason === "error") return { sessionId: id, status: "error", access, text: session.lastReply(), error: last.errorMessage ?? encodeError(new AppError("generic")), ...refused };
			return { sessionId: id, status: "success", access, text: session.lastReply(), ...refused };
		} catch (err) {
			const blocked = gate.takeBlocked();
			return { sessionId: id, status: "error", access, text: session.lastReply(), error: err instanceof Error ? err.message : String(err), ...(blocked.length ? { blocked } : {}) };
		} finally {
			clearTimeout(timeout);
			unsubscribe?.();
			options.signal?.removeEventListener("abort", stop);
			if (resumed) {
				// The chat carries on as it was: the user may be looking at it.
				gate.unattended = before.unattended;
				gate.unattendedAllow = before.unattendedAllow;
				bridge.headless = before.headless;
			} else {
				// Nobody is subscribed to this session; release it once saved. It stays in the sidebar from disk.
				await this.closeSession(id).catch(() => {});
			}
			this.listener.sessionsChanged();
		}
	}

	private async prompt(sessionId: string, text: string, images: ImageContent[] | undefined, delivery: "steer" | "followUp" | undefined): Promise<PromptDisposition> {
		const live = this.require(sessionId);
		const context = live.handoff ? handoffBlock(live.handoff) : undefined;
		// Only the chat.send RPC passes a delivery, so a steer is always the user's own words (goal turns and plugin runs use "send").
		if (delivery === "steer" && live.session.isStreaming) this.signal(live, "steer", { text });
		const disposition = await live.session.prompt({ text, images, ...(context ? { context } : {}) }, delivery ?? "send");
		if (context) live.handoff = undefined;
		// The runtime may have had to start a session of its own to take the message (a Codex thread it no longer had).
		this.syncNativeId(sessionId, live);
		return disposition;
	}

	// ---------- message operations ----------

	private resetMessages(id: string, live: LiveSession): void {
		const all = live.session.snapshotState().messages;
		const page = tailPage(all, all.length, OPEN_TURNS);
		this.listener.event(id, { type: "messages_reset", messages: page.messages, ...(page.offset > 0 ? { offset: page.offset } : {}) });
		this.listener.sessionsChanged();
	}

	private async deleteMessage(sessionId: string, ref: MessageRef): Promise<void> {
		const live = this.require(sessionId);
		if (!live.session.deleteMessages) throw new AppError("notSupported");
		await live.session.deleteMessages(ref);
		this.resetMessages(sessionId, live);
	}

	/** Reports what the user did to a chat to the plugins that watch (see `PluginSessions`). Never throws into the chat. */
	private signal(live: LiveSession, kind: SessionSignalKind, extra: { text?: string; edited?: boolean }): void {
		const text = extra.text === undefined ? undefined : extra.text.slice(0, SIGNAL_TEXT_MAX);
		this.runtime.plugins.emitSignal({ sessionId: live.session.id, runtime: live.session.ref().runtime, kind, ...(text !== undefined ? { text } : {}), ...(extra.edited !== undefined ? { edited: extra.edited } : {}), at: Date.now() });
	}

	/** A finished assistant message that ended in an error is a `failure` signal. */
	private reportFailure(id: string, session: RuntimeSession | undefined, message: ChatMessage): void {
		const m = message as unknown as { role?: string; stopReason?: string; errorMessage?: string };
		if (m.role !== "assistant" || m.stopReason !== "error" || !session) return;
		const live = this.live.get(id);
		if (live) this.signal(live, "failure", { text: m.errorMessage ?? "" });
	}

	private async retryMessage(sessionId: string, ref: MessageRef, edited?: string): Promise<void> {
		const live = this.require(sessionId);
		if (!live.session.rewind) throw new AppError("notSupported");
		const input = await live.session.rewind(ref, edited);
		const uncarry = input.carried ? this.keepCarried(sessionId, live, input.carried) : undefined;
		this.signal(live, "rework", { text: input.text, edited: edited !== undefined });
		this.syncNativeId(sessionId, live);
		this.resetMessages(sessionId, live);
		try {
			await this.prompt(sessionId, input.text, input.images, undefined);
		} catch (err) {
			// The send was refused (no model, no key...): bring the chat back instead of leaving the message only in an old branch.
			live.session.undoRewind?.();
			uncarry?.();
			this.syncNativeId(sessionId, live);
			this.resetMessages(sessionId, live);
			throw err;
		}
	}

	/**
	 * A resend or fork that starts over in the runtime: the earlier messages stay with the chat and are handed to the model, as
	 * after a switch of agent. Returns how to take that back when a resend is refused.
	 */
	private keepCarried(sessionId: string, live: LiveSession, carried: ChatMessage[]): () => void {
		const setSeed = (seed: ChatMessage[] | undefined): void => {
			const entry = this.index.get(sessionId);
			if (!entry) return;
			const { seed: _old, ...rest } = entry;
			this.index.upsert(seed?.length ? { ...rest, seed } : rest);
		};
		const before = { handoff: live.handoff, seed: this.index.get(sessionId)?.seed };
		live.handoff = buildHandoff(carried, "an earlier session") || undefined;
		setSeed(carried.slice(-SEED_MESSAGES));
		return () => {
			live.handoff = before.handoff;
			setSeed(before.seed);
		};
	}

	/** A runtime can move a chat to another native session (a Claude Code rewind to the start, a lost Codex thread): keep the index on the live one. */
	private syncNativeId(sessionId: string, live: LiveSession): void {
		const entry = this.index.get(sessionId);
		const now = live.session.ref().nativeId;
		if (entry && entry.runtime !== "pi" && entry.nativeId !== now) this.index.upsert({ ...entry, nativeId: now });
	}

	/** The chat a fork of a non-PI session made: opened through its own runtime and listed like any other chat of that agent. */
	private async openForked(sourceId: string, ref: SessionRef, carried?: ChatMessage[]): Promise<LiveSession> {
		const source = this.index.get(sourceId);
		if (!source) throw new AppError("sessionNotFound", { id: sourceId });
		const rt = await this.runtimeFor(ref.runtime, source.agent);
		const history = carried ?? source.seed;
		const live = await this.attach((init) => rt.resume({ ...ref, cwd: source.cwd }, history ? { ...init, history } : init), source.gateway, source.peer ? { name: source.peer.name } : undefined, ref.runtime);
		const now = new Date().toISOString();
		this.index.upsert({ id: ref.id, runtime: ref.runtime, nativeId: ref.nativeId, cwd: source.cwd, created: now, modified: now, messageCount: 0, firstMessage: "", gateway: source.gateway ?? { mode: "native" }, ...(source.agent ? { agent: source.agent } : {}), ...(source.seed && !carried ? { seed: source.seed } : {}), ...(source.peer ? { peer: source.peer } : {}) });
		if (carried) this.keepCarried(ref.id, live, carried);
		return live;
	}

	/** Take one waiting message out of the steer / follow-up queue so it can be edited or dropped. */
	private takeQueued(sessionId: string, kind: "steer" | "followUp", index: number, text: string): { text: string; images?: ImageContent[] } {
		const { session } = this.require(sessionId);
		if (!session.unqueue) throw new AppError("notSupported");
		return session.unqueue(kind, index, text);
	}

	private async forkMessage(sessionId: string, ref: MessageRef): Promise<{ snapshot: SessionSnapshot; editorText?: string }> {
		const live = this.require(sessionId);
		if (!live.session.fork) throw new AppError("notSupported");
		const { editorText, carried, ...forkRef } = await live.session.fork(ref);
		const forked = forkRef.runtime === "pi" ? await this.attach((init) => this.needPi.resume(forkRef, init)) : await this.openForked(sessionId, forkRef, carried);
		const baseName = live.session.snapshotState().name;
		if (baseName) forked.session.setName(`${baseName} (fork)`);
		this.listener.sessionsChanged();
		return { snapshot: this.snapshot(forked), editorText };
	}

	// ---------- settings & filesystem ----------

	private listDirs(path: string | undefined): DirListing {
		const home = homedir();
		// A configured workspace root only matters while it still exists; a stale path must not break the picker.
		const configured = this.workspaceRoot();
		const dir = normalizeDir(path?.trim() || configured || home);
		if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new AppError("dirNotFound", { dir });
		const dirs = readdirSync(dir, { withFileTypes: true })
			.filter((d) => {
				if (d.name.startsWith(".") || d.name.startsWith("$")) return false;
				if (d.isDirectory()) return true;
				if (!d.isSymbolicLink()) return false;
				try {
					return statSync(join(dir, d.name)).isDirectory();
				} catch {
					return false;
				}
			})
			.map((d) => ({ name: d.name, path: join(dir, d.name) }))
			.sort((a, b) => a.name.localeCompare(b.name));
		const parent = dirname(dir);
		const roots =
			process.platform === "win32"
				? [..."CDEFGHIJKLMNOPQRSTUVWXYZ"].map((l) => `${l}:\\`).filter((r) => existsSync(r))
				: ["/"];
		return { path: dir, parent: parent === dir ? null : parent, dirs, roots, home, ...(configured ? { workspaceRoot: configured } : {}) };
	}

	/**
	 * The model Settings picks for a place: its own, else the global default; undefined when neither is set or the
	 * model is gone, so the place keeps behaving as it did before defaults existed.
	 */
	defaultModelFor(surface: DefaultModelSurface): ModelRef | undefined {
		const all = this.runtime.config.get().defaultModels;
		const ref = all[surface] ?? all.global;
		return ref && this.pi?.getModel(ref.provider, ref.id) ? { provider: ref.provider, id: ref.id } : undefined;
	}

	/** Drops the models the user hid in the subscription manage page. */
	private visibleModels<T extends { provider: string; id: string }>(models: T[]): T[] {
		const hidden = new Set(this.runtime.config.get().hiddenModels);
		return hidden.size ? models.filter((m) => !hidden.has(`${m.provider}/${m.id}`)) : models;
	}

	private async subscriptionModels(provider: string): Promise<SubscriptionModel[]> {
		if (!this.pi) return [];
		const hidden = new Set(this.runtime.config.get().hiddenModels);
		return (await this.pi.listProviderModels(provider)).map((m) => ({ id: m.id, name: m.name, hidden: hidden.has(`${provider}/${m.id}`) }));
	}

	/** Switches a chat's context handling; refuses a mode its runtime does not offer. Announces the change to clients. */
	private async setContextMode(live: LiveSession, mode: ContextMode): Promise<void> {
		if (!CONTEXT_MODES.includes(mode)) throw new AppError("contextModeUnsupported");
		if ((live.session.contextMode?.() ?? "auto") === mode) return;
		const offered = live.session.capabilities.contextModes ?? ["auto"];
		if (!offered.includes(mode) || !live.session.setContextMode) throw new AppError("contextModeUnsupported");
		await live.session.setContextMode(mode);
		this.listener.event(live.session.id, { type: "context_mode_changed", mode });
	}

	/** A new chat asked to start in a context mode: when its runtime cannot, the chat is removed again and the call fails. */
	private async startInContextMode(live: LiveSession, mode: ContextMode): Promise<void> {
		try {
			await this.setContextMode(live, mode);
		} catch (err) {
			await this.deleteSession(live.session.id).catch(() => {});
			throw err;
		}
	}

	/** Auto-compaction for every runtime: Bambao's config first, else PI's settings.json, else on. */
	private autoCompaction(): boolean {
		return this.runtime.config.get().autoCompaction ?? this.pi?.autoCompaction() ?? true;
	}

	private hostSettings(): HostSettings {
		return { autoCompaction: this.autoCompaction(), workspaceRoot: this.workspaceRoot(), defaultAgent: this.defaultAgent(), defaultPermission: this.defaultPermission(), defaultThinking: this.defaultThinking(), goalTurns: this.runtime.config.get().goalTurns || GOAL_DEFAULT_TURNS, compactPercent: this.compactPercent(), worktreeMode: this.worktreeMode(), worktreeDefault: this.runtime.config.get().worktreeDefault, worktreeStrategy: this.worktreeStrategy(), worktreeAutoPull: this.runtime.config.get().worktreeAutoPull, recycleDays: this.runtime.config.get().recycleDays, defaultContextMode: this.runtime.config.get().defaultContextMode === "freehand" ? "freehand" : "auto", defaultModels: this.runtime.config.get().defaultModels };
	}

	/** The permission mode new chats start in; unknown values (a hand-edited config) fall back to asking first. */
	private defaultPermission(): PermissionMode {
		const mode = this.runtime.config.get().defaultPermission?.trim();
		return PERMISSION_MODES.find((m) => m === mode) ?? "default";
	}

	/** Auto-compaction threshold in percent; the built-in default when the setting is unset. */
	private compactPercent(): number {
		const set = this.runtime.config.get().compactPercent;
		return set >= 1 ? set : DEFAULT_COMPACT_PERCENT;
	}

	/** Thinking level new chats start in; unset or unknown leaves the choice to the model. */
	private defaultThinking(): ThinkingLevel | undefined {
		const level = this.runtime.config.get().defaultThinking?.trim();
		return THINKING_LEVELS.find((l) => l === level);
	}

	/** The agent new chats start with; falls back to PI when the configured one was deleted or hidden. */
	private defaultAgent(): string {
		const id = this.runtime.config.get().defaultAgent?.trim();
		if (!id || id === "pi") return "pi";
		return this.agentList().some((a) => a.id === id && a.enabled !== false) ? id : "pi";
	}

	/** The configured default workspace root, or "" when unset or gone from this machine. */
	private workspaceRoot(): string {
		const root = this.runtime.config.get().workspaceRoot?.trim();
		if (!root) return "";
		try {
			return existsSync(root) && statSync(root).isDirectory() ? normalizeDir(root) : "";
		} catch {
			return "";
		}
	}

	/** Creates one new folder for a workspace; rejects traversal and existing names instead of nesting. */
	private async createDir(parent: string, name: string): Promise<DirListing> {
		const base = normalizeDir(parent?.trim() || this.cwd);
		const clean = name?.trim();
		if (!clean) throw new AppError("folderNameEmpty");
		if (/[\\/]/.test(clean) || clean === "." || clean === "..") throw new AppError("folderNameInvalid", { name: clean });
		if (!existsSync(base) || !statSync(base).isDirectory()) throw new AppError("dirNotFound", { dir: base });
		const target = join(base, clean);
		if (existsSync(target)) throw new AppError("folderExists", { name: clean });
		await mkdir(target, { recursive: false });
		return this.listDirs(base);
	}

	// ---------- RPC handlers ----------

	private readonly handlers: Handlers = {
		"host.info": () => ({
			version: BAMBAO_VERSION,
			piVersion: this.pi?.version ?? "",
			protocol: PROTOCOL_VERSION,
			cwd: this.cwd,
			platform: process.platform,
		}),

		"session.list": ({ workspaceIds }) => this.listSessions(workspaceIds),
		"session.create": async ({ cwd, name, runtime: kind, agent, model, gateway, worktree, peer: peerGrant, contextMode }, caller) => {
			const peer = peerFromGrant(peerGrant, kind);
			const dir = cwd?.trim() || this.cwd;
			if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new AppError("workdirNotFound", { dir });
			await this.workspaces.add(dir);
			const { wt, note } = await this.tryWorktree(dir, worktree);
			const workDir = wt?.cwd ?? dir;
			let live: LiveSession;
			try {
				live = kind && kind !== "pi" ? await this.createExternal(kind, agent, workDir, parseDeviceAgent(agent) ? { mode: "native" } : this.gatewayFromModel(model, gateway), undefined, peer, model) : await this.attach((init) => this.needPi.create({ ...init, cwd: normalizeDir(workDir) }));
			} catch (err) {
				if (wt) await this.worktrees.dispose(wt).catch(() => {});
				throw err;
			}
			if (wt) {
				await this.worktrees.bind(live.session.id, wt);
				this.guardWorktree(live, live.session.id);
			}
			if (contextMode === "freehand") await this.startInContextMode(live, contextMode);
			if (note) live.bridge.context().notify(note, "warning");
			if (name?.trim()) live.session.setName(name.trim());
			if (isShareIdentity(caller?.identity)) {
				// A guest's chat belongs to the machine's user, and starts no higher than the guest may drive it.
				const grant = this.shares.grantOf(caller.identity.share.grantId);
				if (grant && !modeWithin(live.gate.mode, grant.maxMode)) live.gate.setMode(grant.maxMode);
			}
			// The model Settings picks for new chats; a chat made for another agent keeps that agent's own models.
			if (!kind || kind === "pi") {
				// A model named by the caller (a chat started from another device) wins over the setting.
				const preset = model ?? this.defaultModelFor("newChat");
				const own = live.session.snapshotState().model;
				if (preset && (own?.provider !== preset.provider || own.id !== preset.id)) await live.session.setModel(preset).catch(() => undefined);
			}
			// The configured starting level, if this model offers it; otherwise keep the model's own default.
			const wanted = this.defaultThinking();
			if (wanted && live.session.snapshotState().availableThinkingLevels.includes(wanted)) await live.session.setThinking(wanted);
			this.listener.sessionsChanged();
			return this.snapshot(live);
		},
		"session.setContextMode": async ({ sessionId, mode }) => {
			await this.setContextMode(await this.open(sessionId), mode);
			return null;
		},
		// FreeHand is PI only: other runtimes do not implement the report and answer null.
		"session.freehand": async ({ sessionId }) => (await this.open(sessionId)).session.freehandReport?.() ?? null,
		"session.switchRuntime": async ({ sessionId, runtime: kind, agent, model, gateway }) => {
			const source = await this.open(sessionId);
			if (source.session.isStreaming) throw new AppError("generic");
			const live = await this.carryOver(sessionId, source, { kind, agent, dir: source.session.snapshotState().cwd, gateway: this.gatewayFromModel(model, gateway), move: true });
			this.listener.sessionsChanged();
			return this.snapshot(live);
		},
		"session.transfer": async ({ sessionId, cwd, mode }) => ({ sessionId: await this.transferSession(sessionId, cwd, mode === "move") }),
		"session.open": async ({ sessionId, tail }) => {
			const live = await this.open(sessionId);
			this.warmed = this.warmed.filter((id) => id !== sessionId);
			return this.snapshot(live, tail);
		},
		"session.warm": async ({ sessionId }) => {
			// Only PI sessions are cheap to hold; the others would start a child process for a hover.
			const entry = this.index.get(sessionId);
			if (this.live.has(sessionId) || (entry && entry.runtime !== "pi")) return null;
			await this.open(sessionId);
			this.warmed = [...this.warmed.filter((id) => id !== sessionId), sessionId];
			// Hovering many conversations must not leave them all open: release the oldest unclaimed ones.
			while (this.warmed.length > MAX_WARMED) {
				const old = this.warmed.shift()!;
				const live = this.live.get(old);
				if (live && !live.session.isStreaming) await this.closeSession(old);
			}
			return null;
		},
		"session.toolResult": async ({ sessionId, toolCallId }) => {
			const content = fullResultContent((await this.open(sessionId)).session.snapshotState().messages, toolCallId);
			if (!content) throw new AppError("messageNotFound");
			return { content };
		},
		"file.stat": async ({ sessionId, path }, caller) => {
			const file = await this.downloadable(sessionId, path, caller);
			return file ? { exists: true, name: file.name, size: file.size } : { exists: false };
		},
		"file.link": async ({ sessionId, path }, caller) => {
			const file = await this.downloadable(sessionId, path, caller);
			if (!file) throw new AppError("fileNotFound", { path });
			return { id: issueTicket(file), name: file.name };
		},
		"file.read": async ({ sessionId, path, offset, length }, caller) => {
			const file = await this.downloadable(sessionId, path, caller);
			if (!file) throw new AppError("fileNotFound", { path });
			return readChunk(file, offset, length);
		},
		"session.messages": async ({ sessionId, before, turns }) => {
			const messages = (await this.open(sessionId)).session.snapshotState().messages;
			const end = Math.max(0, Math.min(before, messages.length));
			return tailPage(messages, end, turnsWanted(turns, PAGE_TURNS));
		},
		"session.prompts": async ({ sessionId }) => ({ prompts: promptMarks((await this.open(sessionId)).session.snapshotState().messages) }),
		"session.suggestReplies": ({ sessionId }) => this.suggestReplies(sessionId),
		"session.rename": async ({ sessionId, name }) => {
			(await this.open(sessionId)).session.setName(name.trim());
			this.listener.sessionsChanged();
			return null;
		},
		"session.close": async ({ sessionId }) => {
			await this.closeSession(sessionId);
			this.listener.sessionsChanged();
			return null;
		},
		"session.read": async ({ sessionId }) => {
			// Other windows and devices drop their mark too.
			if (this.unread.set(sessionId, null)) this.listener.sessionsChanged();
			return null;
		},
		"session.archive": async ({ sessionId, archived }) => {
			await this.workspaces.setArchived(sessionId, archived);
			if (archived) await this.closeSession(sessionId);
			this.listener.sessionsChanged();
			return null;
		},
		"session.delete": async ({ sessionId }) => {
			await this.deleteSession(sessionId);
			return null;
		},

		"message.delete": async ({ sessionId, ref }) => {
			await this.deleteMessage(sessionId, ref);
			return null;
		},
		"message.retry": async ({ sessionId, ref }) => {
			await this.retryMessage(sessionId, ref);
			return null;
		},
		"message.edit": async ({ sessionId, ref, text }) => {
			await this.retryMessage(sessionId, ref, text);
			return null;
		},
		"chat.unqueue": ({ sessionId, kind, index, text }) => this.takeQueued(sessionId, kind, index, text),
		"message.fork": ({ sessionId, ref }) => this.forkMessage(sessionId, ref),

		"workspace.list": async () => {
			// Nothing here needs the session index: the store already knows which folders were used. Reading
			// every session file to answer this made opening a workspace as slow as listing all history.
			return this.workspaces.list();
		},
		"workspace.add": async ({ path, name, extraPaths }) => {
			const w = await this.workspaces.add(path, name, extraPaths);
			this.listener.sessionsChanged();
			return w;
		},
		"workspace.setFolders": async ({ id, extraPaths }) => {
			const w = await this.workspaces.setFolders(id, extraPaths);
			this.listener.sessionsChanged();
			return w;
		},
		"workspace.rename": async ({ id, name }) => {
			const w = await this.workspaces.rename(id, name);
			this.listener.sessionsChanged();
			return w;
		},
		"workspace.open": async ({ id }) => {
			const w = (await this.workspaces.list()).find((x) => x.id === id);
			if (!w) throw new AppError("workspaceNotFound", { id });
			if (!existsSync(w.path) || !statSync(w.path).isDirectory()) throw new AppError("dirNotFound", { dir: w.path });
			await openInFileManager(w.path).catch(() => {
				throw new AppError("generic");
			});
			return null;
		},
		"workspace.remove": async ({ id }) => {
			await this.workspaces.remove(id);
			this.listener.sessionsChanged();
			return null;
		},
		"workspace.setWorktree": async ({ id, mode }) => {
			if (!["inherit", "off", "on"].includes(mode)) throw new AppError("generic");
			const w = await this.workspaces.setWorktree(id, mode);
			this.listener.sessionsChanged();
			return w;
		},
		"worktree.status": ({ sessionId }) => this.worktrees.status(sessionId),
		"worktree.sync": ({ sessionId }) => {
			this.refuseWhileRunning(sessionId);
			return this.worktrees.sync(sessionId);
		},
		"worktree.pullBase": async ({ sessionId }) => {
			this.refuseWhileRunning(sessionId);
			const result = await this.worktrees.pullBase(sessionId);
			this.listener.sessionsChanged();
			return result;
		},
		"worktree.restoreBackup": async ({ sessionId, drop }) => {
			const result = await this.worktrees.restoreBackup(sessionId, drop);
			this.listener.sessionsChanged();
			return result;
		},
		"worktree.merge": async ({ sessionId, strategy, message, resolve }) => {
			this.refuseWhileRunning(sessionId);
			const result = await this.worktrees.merge(sessionId, strategy ?? this.worktreeStrategy(), message, resolve);
			this.listener.sessionsChanged();
			return result;
		},
		"worktree.discard": async ({ sessionId }) => {
			this.refuseWhileRunning(sessionId);
			await this.worktrees.discard(sessionId);
			const live = this.live.get(sessionId);
			if (live) live.gate.guard = undefined;
			this.listener.sessionsChanged();
			return null;
		},
		"worktree.diff": ({ sessionId, path }) => this.worktrees.diff(sessionId, path),
		"worktree.pending": async ({ workspaceId: id }) =>
			Promise.all(this.worktrees.pending(id).map(async ({ sessionId, wt }) => ({ sessionId, branch: wt.branch, files: await this.worktrees.fileCount(sessionId) }))),
		"fs.dirs": ({ path }) => this.listDirs(path),
		"fs.pick": async ({ start, title }) => {
			const from = start && existsSync(start) ? start : undefined;
			return { path: await pickFolderNative(from, title || "Choose a folder") };
		},
		"system.apps": () => listExternalApps(),
		"system.openIn": async ({ app, path }) => {
			// Only folders the user added as workspaces: a client must not be able to launch arbitrary paths.
			const norm = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p).replace(/[\\/]+$/, "");
			const rooms = norm(join(this.runtime.dataDir, "plugin-data", "groups", "rooms"));
			const inRooms = ((at) => at === rooms || at.startsWith(rooms + (process.platform === "win32" ? "\\" : "/")))(norm(resolve(path)));
			if (!inRooms && !(await this.workspaces.list()).some((w) => norm(w.path) === norm(path))) throw new AppError("dirNotWorkspace");
			await openInExternalApp(app, path);
			return { ok: true as const };
		},
		"system.open": async ({ url }) => {
			await openUrlNative(url);
			return { ok: true as const };
		},
		"fs.mkdir": ({ parent, name }) => this.createDir(parent, name),
		"fs.clone": async ({ url, parent, name }) => {
			const base = normalizeDir(parent?.trim() || this.cwd);
			if (!existsSync(base) || !statSync(base).isDirectory()) throw new AppError("dirNotFound", { dir: base });
			return { path: await cloneRepo(url, base, name) };
		},

		"settings.get": () => this.hostSettings(),
		"settings.set": async ({ defaultModels, autoCompaction, workspaceRoot, defaultAgent, defaultPermission, defaultThinking, goalTurns, compactPercent, defaultContextMode, worktreeMode, worktreeDefault, worktreeStrategy, worktreeAutoPull, recycleDays }) => {
			if (typeof autoCompaction === "boolean") {
				// Bambao's config is the source for every runtime; PI's settings.json mirrors it for the TUI.
				await this.runtime.config.setAutoCompaction(autoCompaction);
				await this.pi?.setAutoCompaction(autoCompaction);
				// Live sessions cache their own SettingsManager.
				for (const { session } of this.live.values()) session.setAutoCompaction?.(autoCompaction);
			}
			if (typeof workspaceRoot === "string") {
				const next = workspaceRoot.trim();
				if (next && (!existsSync(next) || !statSync(next).isDirectory())) throw new AppError("dirNotFound", { dir: next });
				await this.runtime.config.setWorkspaceRoot(next);
			}
			if (typeof defaultAgent === "string") {
				const next = defaultAgent.trim() || "pi";
				if (next !== "pi" && !this.agentList().some((a) => a.id === next)) throw new AppError("notFound", { what: next });
				await this.runtime.config.setDefaultAgent(next);
			}
			if (typeof defaultPermission === "string") {
				if (!PERMISSION_MODES.includes(defaultPermission)) throw new AppError("unknownPermissionMode", { mode: String(defaultPermission) });
				await this.runtime.config.setDefaultPermission(defaultPermission);
			}
			if (worktreeMode !== undefined || worktreeDefault !== undefined || worktreeStrategy !== undefined || worktreeAutoPull !== undefined) {
				if (worktreeMode !== undefined && !["off", "ask", "on"].includes(worktreeMode)) throw new AppError("generic");
				if (worktreeStrategy !== undefined && !["squash", "merge", "apply"].includes(worktreeStrategy)) throw new AppError("generic");
				await this.runtime.config.setWorktree({ mode: worktreeMode, default: typeof worktreeDefault === "boolean" ? worktreeDefault : undefined, strategy: worktreeStrategy, autoPull: typeof worktreeAutoPull === "boolean" ? worktreeAutoPull : undefined });
			}
			for (const [surface, model] of Object.entries(defaultModels ?? {})) await this.runtime.config.setDefaultModel(surface, model);
			if (typeof recycleDays === "number") await this.runtime.config.setRecycleDays(recycleDays);
			if (typeof compactPercent === "number") await this.runtime.config.setCompactPercent(compactPercent);
			if (typeof defaultContextMode === "string") {
				if (!CONTEXT_MODES.includes(defaultContextMode as ContextMode)) throw new AppError("contextModeUnsupported");
				await this.runtime.config.setDefaultContextMode(defaultContextMode);
			}
			if (typeof autoCompaction === "boolean" || typeof compactPercent === "number") this.policies.invalidate();
			if (typeof defaultThinking === "string") {
				// An empty string clears it: new chats then keep whatever level their model starts at.
				const next = defaultThinking.trim();
				if (next && !THINKING_LEVELS.includes(next as ThinkingLevel)) throw new AppError("generic");
				await this.runtime.config.setDefaultThinking(next);
			}
			if (typeof goalTurns === "number") await this.runtime.config.setGoalTurns(Math.min(GOAL_MAX_TURNS, goalTurns));
			return this.hostSettings();
		},
		"session.stats": ({ sessionId }) => this.sessionStats(sessionId),

		"usage.stats": async ({ days }) => {
			// PI's transcripts plus the ledger of the other runtimes' settled turns.
			const extra = await this.usageLedger.groupsList();
			return this.pi ? this.pi.collectUsage(days ?? 0, extra) : collectUsage([], days ?? 0, new Date(), extra);
		},

		"chat.prompt": async ({ sessionId, text: typed, images, files, delivery }, caller) => {
			if (!typed.trim() && !images?.length && !files?.length) throw new AppError("messageEmpty");
			// /btw goes to the side thread from any client and never reaches the conversation. Guests cannot use it (ask.* is not shared).
			const question = !isShareIdentity(caller?.identity) && !images?.length && !files?.length ? parseAskCommand(typed) : undefined;
			if (question !== undefined) {
				this.require(sessionId);
				this.ask.send(sessionId, question);
				return { disposition: "handled" as const };
			}
			// Like a granted team member, a share guest's words are marked so the owner and the agent know who spoke.
			const text = isShareIdentity(caller?.identity) ? `[来自 ${caller.identity.name ?? "共享访客"}] ${typed}` : typed;
			checkImages(images);
			// The default Bambao gateway needs an account: refuse before anything leaves the machine.
			if (this.require(sessionId).session.snapshotState().model?.provider === BAMBAO_GATEWAY_ID && !(await this.center.signedIn())) throw new AppError("centerNotLoggedIn");
			const wt = this.worktrees.get(sessionId);
			if (wt && wt.state !== "active") throw new AppError("worktreeGone");
			// Documents the model cannot read itself: stored in a temporary folder, and the message says where.
			const saved = files?.length ? await saveAttachments(sessionId, files) : [];
			const body = withAttachmentNote(text, saved);
			const goal = !saved.length && !images?.length ? await this.goalCommand(sessionId, text) : null;
			if (goal) return { disposition: goal };
			const untitled = this.needsTitle(sessionId);
			const disposition = await this.prompt(sessionId, body, images, delivery);
			if (untitled) {
				// The list refreshed at agent_start, before the message was in it; show the message now, the title follows.
				this.listener.sessionsChanged();
				void this.autoTitle(sessionId, typed);
			}
			return { disposition };
		},
		"goal.set": async ({ sessionId, objective, maxTurns }) => {
			this.require(sessionId);
			if (!objective?.trim()) throw new AppError("messageEmpty");
			return this.goals.set(sessionId, objective, maxTurns);
		},
		"goal.control": async ({ sessionId, action }) => {
			this.require(sessionId);
			if (action === "pause") return this.goals.pause(sessionId);
			if (action === "resume") return this.goals.resume(sessionId);
			return this.goals.clear(sessionId);
		},
		"goal.setTurns": async ({ sessionId, maxTurns }) => {
			this.require(sessionId);
			return this.goals.setTurns(sessionId, maxTurns);
		},
		"goal.setObjective": async ({ sessionId, objective }) => {
			this.require(sessionId);
			if (!objective?.trim()) throw new AppError("messageEmpty");
			return this.goals.setObjective(sessionId, objective);
		},
		"ask.get": async ({ sessionId }) => {
			this.watch.revive(sessionId);
			return this.ask.state(sessionId);
		},
		"ask.watch": async ({ sessionId, goal, maxRounds }) => {
			this.require(sessionId);
			// One driver at a time: a running /goal would prompt the same agent after every run.
			this.goals.pause(sessionId, "已交给问一下托管");
			this.watch.start(sessionId, goal, maxRounds);
			return this.ask.state(sessionId);
		},
		"ask.watchControl": async ({ sessionId, action }) => {
			if (action === "resume") {
				this.require(sessionId);
				this.goals.pause(sessionId, "已交给问一下托管");
			}
			this.watch.control(sessionId, action);
			return this.ask.state(sessionId);
		},
		"ask.send": async ({ sessionId, question }) => this.ask.send(sessionId, question),
		"ask.abort": async ({ sessionId }) => {
			this.ask.abort(sessionId);
			return null;
		},
		"ask.thinking": async ({ sessionId, level }) => this.ask.setThinking(sessionId, level),
		"ask.model": async ({ sessionId, model }) => this.ask.setModel(sessionId, model),
		"ask.clear": async ({ sessionId }) => this.ask.clear(sessionId),
		"ask.restore": async ({ sessionId, undoToken }) => this.ask.restore(sessionId, undoToken),
		"ask.relay": async ({ sessionId, turnId }) => this.ask.relay(sessionId, turnId),
		"ask.proposal": async ({ sessionId, proposalId, action, text }) => this.ask.decide(sessionId, proposalId, action, text),
		"chat.abort": async ({ sessionId }) => {
			const live = this.require(sessionId);
			if (live.session.isStreaming) this.signal(live, "abort", {});
			await live.session.abort();
			return null;
		},
		"chat.compact": ({ sessionId, instructions }) => {
			const { session } = this.require(sessionId);
			if (!session.compact) throw new AppError("generic");
			// Runs on in the background; failures reach the UI through the `compaction_end` event.
			void session.compact(instructions);
			return null;
		},

		"model.list": async () => this.visibleModels(this.pi ? await this.pi.listModels({ mode: "native" }) : []),
		"runtime.list": async (): Promise<RuntimeInfo[]> => {
			const out: RuntimeInfo[] = [{ id: "pi", name: "PI", kind: "pi", health: this.pi ? await this.pi.probe() : { available: false, missing: true }, capabilities: PI_CAPABILITIES }];
			// Probes start processes (an ACP handshake takes seconds): run them side by side.
			const agents = await Promise.all(
				this.agentList()
					.filter((a) => a.enabled !== false)
					.map(async (agent): Promise<RuntimeInfo> => {
						const rt = await this.runtimeFor(agent.kind, agent.id).catch(() => undefined);
						const health = (await rt?.probe().catch((err: unknown) => ({ available: false, reason: err instanceof Error ? err.message : String(err) }))) ?? { available: false, reason: "unavailable" };
						return {
							id: agent.id,
							name: agent.name,
							kind: agent.kind,
							health: health.available ? health : { ...health, ...(await agentStatuses(this.runtime.dataDir, agent.id)) },
							capabilities: CAPABILITIES[agent.kind],
						};
					}),
			);
			return [...out, ...agents, ...(await this.deviceAgents())];
		},
		"device.sync": async ({ devices }, caller) => {
			// The list holds other machines' tokens: only the user themselves may replace it, never a share guest.
			if (isShareIdentity(caller?.identity)) throw new AppError("shareForbidden", { method: "device.sync" });
			await this.devices.replace(devices);
			return null;
		},
		"runtime.models": async ({ runtime: kind, agent }) => {
			if (kind === "pi") return this.visibleModels(this.pi ? await this.pi.listModels({ mode: "native" }) : []);
			const rt = await this.runtimeFor(kind, agent);
			if (!rt.listAllModels) return rt.listModels({ mode: "native" });
			// Only Claude Code reaches another device's gateway so far.
			const devices = kind === "claude-code" ? this.deviceGateways() : [];
			return (await rt.listAllModels([...this.runtime.config.gateways(), ...devices])).map((m) => this.withDevice(m, devices));
		},
		"agent.list": () => this.agentList(),
		"agent.syncSessions": async ({ id }) => {
			const agent = this.agentList().find((a) => a.id === id);
			if (!agent) throw new AppError("notFound", { what: id });
			const rt = await this.runtimeFor(agent.kind, agent.id);
			const native = (await rt.listNative()).filter((n) => n.cwd);
			const known = new Set(this.index.list().filter((e) => e.runtime === agent.kind).map((e) => e.nativeId));
			const before = (await this.workspaces.list()).length;
			await this.workspaces.ensure(native.map((n) => ({ path: this.worktrees.rootOf(n.cwd), modified: n.modified })));
			let added = 0;
			for (const n of native) {
				if (known.has(n.ref.nativeId)) continue;
				known.add(n.ref.nativeId);
				this.index.upsert({
					id: n.ref.id,
					runtime: agent.kind,
					nativeId: n.ref.nativeId,
					cwd: normalizeDir(n.cwd),
					...(n.name ? { name: n.name } : {}),
					created: n.created,
					modified: n.modified,
					messageCount: n.messageCount,
					firstMessage: titleWithoutNote(n.firstMessage).slice(0, 200),
					gateway: { mode: "native" },
					...(agent.id !== agent.kind ? { agent: agent.id } : {}),
				});
				added++;
			}
			await this.index.flush();
			if (added) this.listener.sessionsChanged();
			return { found: native.length, added, workspaces: (await this.workspaces.list()).length - before };
		},
		"agent.save": async ({ agent }) => {
			const saved = await this.runtime.config.saveAgent(agent);
			// A new executable, environment or server applies to chats started from now on.
			this.retireRuntime(saved.id);
			return saved;
		},
		"agent.delete": async ({ id }) => {
			// Built-ins cannot be removed: dropping the override resets them.
			await this.runtime.config.deleteAgent(id);
			this.retireRuntime(id);
			return null;
		},
		/** Installs (or upgrades to the latest) a third-party CLI into Bambao's own folder; it is used from the next chat on. */
		"agent.install": async ({ kind, agent }) => {
			// Agents not on npm (Antigravity) are installed with the vendor's own command, fixed in the preset.
			if (agent && !AGENT_PACKAGES[agent] && installScriptOf(agent)) {
				await runInstallScript(agent);
				for (const key of [...this.externalRuntimes.keys()]) this.retireRuntime(key);
				return { command: agentPreset(agent)?.command ?? agent };
			}
			const id = this.packageAgent(agent ?? kind);
			try {
				// A CLI that is already installed with npm is updated where it is, whoever installed it; otherwise it goes
				// into Bambao's own folder.
				// Claude Code is driven through the Agent SDK, which the installer does not carry either.
				if (id === "claude-code" && !(await optionalPackageStatus(this.runtime.dataDir, "claude-agent-sdk")).installed) await installOptionalPackage(this.runtime.dataDir, "claude-agent-sdk");
				const profile = this.profileOf(agent ?? kind ?? id);
				const running = agentEntry(this.runtime.dataDir, id, { ...process.env, ...(profile?.env ?? {}) });
				const { command } = await installAgentCli(this.runtime.dataDir, id, running ? npmPrefixOf(id, running) : undefined);
				for (const key of [...this.externalRuntimes.keys()]) this.retireRuntime(key);
				return { command };
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				// Windows keeps a running executable locked, so npm cannot replace it while a chat uses it.
				if (/EBUSY|EPERM|resource busy|operation not permitted/i.test(message)) throw new Error(`${message}\n\nThe CLI is in use: close the chats that use this agent (or stop its server) and try again.`);
				throw err;
			}
		},
		"agent.uninstall": async ({ kind, agent }) => {
			const id = this.packageAgent(agent ?? kind);
			await uninstallAgentCli(this.runtime.dataDir, id);
			for (const key of [...this.externalRuntimes.keys()]) this.retireRuntime(key);
			return null;
		},
		"package.optionalList": () => Promise.all((Object.keys(OPTIONAL_PACKAGES) as OptionalPackageId[]).map((id) => optionalPackageStatus(this.runtime.dataDir, id))),
		"package.optionalInstall": async ({ id }) => {
			if (!isOptionalPackage(id)) throw new AppError("notFound", { what: id });
			await installOptionalPackage(this.runtime.dataDir, id);
			return optionalPackageStatus(this.runtime.dataDir, id);
		},
		"package.optionalUninstall": async ({ id }) => {
			if (!isOptionalPackage(id)) throw new AppError("notFound", { what: id });
			await uninstallOptionalPackage(this.runtime.dataDir, id);
			if (id === "claude-agent-sdk") for (const key of [...this.externalRuntimes.keys()]) this.retireRuntime(key);
			return optionalPackageStatus(this.runtime.dataDir, id);
		},
		// The desktop shell sets BAMBAO_PI_DIR only for the copy it installed (and can reinstall) itself.
		"pi.updateInfo": ({ refresh }) => piUpdateInfo({ current: this.pi?.version, managed: !!process.env.BAMBAO_PI_DIR?.trim(), refresh: refresh === true }),
		"agent.checkUpdates": async ({ id, refresh }) => {
			const agents = this.agentList().filter((a) => (id ? a.id === id : a.enabled !== false));
			return Promise.all(agents.map((a) => this.updateInfo(a, refresh === true)));
		},
		"model.set": async ({ sessionId, model }) => {
			const { session } = this.require(sessionId);
			if (session.ref().runtime !== "pi") {
				// The external runtime owns the model list; it emits `model_changed` itself.
				await session.setModel(model);
				// The model decides the route, so a gateway change must survive reopening the chat.
				this.index.patch(sessionId, { gateway: this.gatewayFromModel(model) });
				return null;
			}
			const target = this.needPi.getModel(model.provider, model.id);
			if (!target) throw new AppError("modelNotFound", { provider: model.provider, id: model.id });
			await session.setModel(model);
			this.listener.event(sessionId, { type: "model_changed", model: toModelRef(target) });
			this.listener.event(sessionId, { type: "thinking_level_changed", level: session.snapshotState().thinkingLevel });
			return null;
		},
		"thinking.set": async ({ sessionId, level }) => {
			await this.require(sessionId).session.setThinking(level);
			return null;
		},
		"permission.set": async ({ sessionId, mode }) => {
			if (!PERMISSION_MODES.includes(mode)) throw new AppError("unknownPermissionMode", { mode: String(mode) });
			await this.require(sessionId).session.setPermissionMode(mode);
			return null;
		},

		"subagent.detail": ({ sessionId, id }) => this.require(sessionId).subagents.detail(id),
		"subagent.stop": async ({ sessionId, id }) => {
			this.require(sessionId).subagents.stop(id);
			return null;
		},

		"commands.list": async ({ sessionId }) => [GOAL_COMMAND, ASK_SLASH_COMMAND, ...(await this.require(sessionId).session.commands())],
		"tools.list": ({ sessionId }) => this.require(sessionId).session.tools(),

		"ui.respond": ({ sessionId, requestId, response }) => {
			this.require(sessionId).bridge.respond(requestId, response);
			return null;
		},

		"gateway.list": () => this.runtime.config.gateways().map(redactGateway),
		"gateway.save": async ({ gateway }) => {
			if (gateway.readOnly || this.runtime.config.gateways().find((g) => g.id === gateway.id)?.readOnly) throw new AppError("gatewayReadOnly");
			const saved = await this.runtime.config.saveGateway(gateway);
			this.pi?.syncGateways();
			this.listener.gatewaysChanged();
			return redactGateway(saved);
		},
		"gateway.delete": async ({ id }) => {
			if (this.runtime.config.gateways().find((g) => g.id === id)?.readOnly) throw new AppError("gatewayReadOnly");
			await this.runtime.config.deleteGateway(id);
			this.pi?.syncGateways();
			this.listener.gatewaysChanged();
			return null;
		},
		"gateway.test": async ({ id, model }) => {
			const g = this.runtime.config.gateways().find((x) => x.id === id);
			if (!g) throw new AppError("gatewayNotFound", { id });
			const modelId = model ?? g.models[0]?.id;
			const target = modelId && this.needPi.getModel(id, modelId);
			if (!target) throw new AppError("gatewayNotRegistered");
			const started = performance.now();
			try {
				const reply = await this.needPi.completeSimple(
					target,
					{ messages: [{ role: "user", content: "Reply with the single word: OK", timestamp: Date.now() }] },
					{ signal: AbortSignal.timeout(30_000) },
				);
				const latencyMs = Math.round(performance.now() - started);
				if (reply.stopReason === "error") return { ok: false, latencyMs, message: reply.errorMessage ?? encodeError(new AppError("generic")) };
				const text = reply.content.map((c) => (c.type === "text" ? c.text : "")).join("").trim();
				return { ok: true, latencyMs, message: text.slice(0, 200) || encodeError(new AppError("emptyReply")) };
			} catch (err) {
				return { ok: false, latencyMs: Math.round(performance.now() - started), message: err instanceof Error ? err.message : String(err) };
			}
		},

		"gateway.models": async ({ gateway }) => {
			const existing = this.runtime.config.gateways().find((x) => x.id === gateway.id);
			const merged = mergeGatewayUpdate(gateway, existing);
			if (!/^https?:\/\//.test(merged.baseUrl ?? "")) throw new AppError("baseUrlScheme");
			return listModels(merged, { signal: AbortSignal.timeout(20_000) });
		},

		"gateway.pricing": ({ models }) => {
			// Official prices live on built-in providers; user gateways are registered at zero cost and must not match.
			const norm = (id: string) => id.toLowerCase().replace(/^.*\//, "").replace(/[\s_.:]+/g, "-");
			const exact = new Map<string, ModelPricing>();
			const loose = new Map<string, ModelPricing>();
			for (const m of this.pi?.getModels() ?? []) {
				if (this.pi?.registeredGateways.has(m.provider)) continue;
				const c = m.cost;
				if (!c || (!c.input && !c.output)) continue;
				const price = { input: c.input, output: c.output, cacheRead: c.cacheRead ?? 0, cacheWrite: c.cacheWrite ?? 0 };
				if (!exact.has(m.id.toLowerCase())) exact.set(m.id.toLowerCase(), price);
				if (!loose.has(norm(m.id))) loose.set(norm(m.id), price);
			}
			const out: Record<string, ModelPricing> = {};
			for (const id of models) {
				const hit = exact.get(id.toLowerCase()) ?? loose.get(norm(id));
				if (hit) out[id] = hit;
			}
			return out;
		},

		"gateway.defaults": async ({ models, url }) => {
			const source = (url ?? "").trim() || DEFAULT_CATALOG_URL;
			if (!/^https?:\/\//i.test(source)) throw new AppError("baseUrlScheme");
			const cached = this.catalogs.get(source);
			let catalog: ModelCatalog;
			if (cached && Date.now() - cached.at < 10 * 60_000) catalog = cached.catalog;
			else {
				const res = await fetch(source, { signal: AbortSignal.timeout(20_000), headers: { accept: "application/json" } });
				if (!res.ok) throw new AppError("fetchFailed", { status: res.status });
				catalog = parseModelCatalog(await res.json());
				if (!catalog.count) throw new AppError("catalogEmpty");
				this.catalogs.set(source, { at: Date.now(), catalog });
			}
			return { source, defaults: matchModelDefaults(catalog, models) };
		},
		"devices.list": (_params, caller) => {
			this.ownerOnly("devices.list", caller);
			return this.deviceHub.state();
		},
		"devices.setOpen": async ({ open }, caller) => {
			this.ownerOnly("devices.setOpen", caller);
			await this.runtime.config.setDevicesOpen(open === true);
			this.deviceHub.openChanged();
			return null;
		},
		"devices.ping": ({ id }, caller) => {
			this.ownerOnly("devices.ping", caller);
			return this.deviceHub.ping(String(id ?? ""));
		},
		"devices.disconnect": ({ id }, caller) => {
			this.ownerOnly("devices.disconnect", caller);
			this.deviceHub.disconnect(String(id ?? ""));
			return null;
		},
		"center.status": ({ refresh }) => this.center.status(refresh === true),
		"center.notifications": () => this.center.notices(),
		"center.notificationsRead": ({ ids, all }) => this.center.markNoticesRead(ids, all === true),
		"center.notificationsDelete": ({ ids }) => this.center.deleteNotices(ids),
		"center.loginStart": () => this.center.loginStart(),
		"center.loginPoll": () => this.center.loginPoll(),
		"center.setGatewayHidden": async ({ hidden }) => {
			await this.center.setGatewayHidden(hidden);
			return null;
		},
		"center.logout": async () => {
			await this.center.logout();
			return null;
		},
		"center.checkin": () => this.center.checkin(),
		"center.redeem": ({ code }) => this.center.redeem(code),
		"center.invite": () => this.center.invite(),
		"center.market": ({ method, path, query, body }) => this.center.market(method, path, { ...(query ? { query } : {}), ...(body !== undefined ? { body } : {}) }),

		"gateway.piList": async () => {
			const existing = new Set(this.runtime.config.gateways().map((g) => g.id));
			return ((await this.pi?.readPiGateways()) ?? []).map(({ gateway: g, missingKey }) => ({
				id: g.id,
				name: g.name,
				baseUrl: g.baseUrl,
				format: g.format,
				models: g.models.length,
				exists: existing.has(g.id),
				missingKey,
			}));
		},
		"gateway.piImport": async ({ ids }) => {
			const existing = new Set(this.runtime.config.gateways().map((g) => g.id));
			const wanted = ids ? new Set(ids) : undefined;
			const imported: string[] = [];
			const skipped: { id: string; reason: string }[] = [];
			for (const { gateway, missingKey } of (await this.pi?.readPiGateways()) ?? []) {
				if (wanted && !wanted.has(gateway.id)) continue;
				if (existing.has(gateway.id)) skipped.push({ id: gateway.id, reason: encodeError(new AppError("gatewayExists")) });
				else if (missingKey) skipped.push({ id: gateway.id, reason: encodeError(new AppError("gatewayKeyUnreadable")) });
				else {
					try {
						await this.runtime.config.saveGateway(gateway);
						imported.push(gateway.id);
					} catch (err) {
						skipped.push({ id: gateway.id, reason: err instanceof Error ? err.message : String(err) });
					}
				}
			}
			if (imported.length) {
				this.pi?.syncGateways();
				this.listener.gatewaysChanged();
			}
			return { imported, skipped };
		},

		"subscription.list": () => (this.pi ? this.pi.subscriptionLogins(() => this.listener.gatewaysChanged()).list() : []),
		// `another`: the vendor already has an account in use; put it away first so this sign-in is added, not replacing it.
		"subscription.login": ({ provider, another }) => (another ? this.subscriptions.startAnother(provider) : this.subscriptions.start(provider)),
		"subscription.status": ({ id }) => this.subscriptions.status(id),
		"subscription.answer": ({ id, promptId, value }) => this.subscriptions.answer(id, promptId, value),
		"subscription.cancel": async ({ id }) => {
			const state = this.subscriptions.cancel(id);
			await this.subscriptions.settled(id);
			return state;
		},
		"subscription.models": ({ provider }) => this.subscriptionModels(provider),
		"subscription.setHidden": async ({ provider, hidden }) => {
			await this.runtime.config.setHiddenModels(provider, hidden);
			this.listener.gatewaysChanged();
			return this.subscriptionModels(provider);
		},
		"subscription.quota": ({ provider }) => (this.pi ? this.pi.subscriptionQuota(provider) : Promise.reject(new AppError("notFound", { what: provider }))),
		"subscription.logout": async ({ provider }) => {
			await this.subscriptions.logout(provider);
			return null;
		},
		"subscription.accounts": async ({ provider }) => (this.pi ? { provider, accounts: await this.pi.accounts.accounts(provider) } : { provider, accounts: [] }),
		"subscription.switchAccount": async ({ provider, id }) => {
			await this.subscriptions.switchTo(provider, id);
			// Another account: its own models and its own allowance.
			this.pi?.syncGateways();
			return { provider, accounts: await (this.pi?.accounts.accounts(provider) ?? []) };
		},
		"subscription.removeAccount": async ({ provider, id }) => {
			if (!this.pi) return null;
			await this.pi.accounts.remove(provider, id);
			this.pi.syncGateways();
			return { provider, accounts: await this.pi.accounts.accounts(provider) };
		},
		"subscription.renameAccount": async ({ provider, id, name }) => {
			if (!this.pi) return null;
			await this.pi.accounts.rename(provider, id, name);
			return { provider, accounts: await this.pi.accounts.accounts(provider) };
		},

		"sync.export": async ({ scopes }) => {
			const want = new Set(scopes);
			return {
				...(want.has("gateways") ? { gateways: this.runtime.config.gateways().filter((g) => !g.readOnly) } : {}),
				...(want.has("settings") ? { settings: pickSyncSettings(this.hostSettings()) } : {}),
				...(want.has("projects") ? { projects: (await this.workspaces.list()).map((w) => ({ path: w.path, name: w.name, ...(w.extraPaths?.length ? { extraPaths: w.extraPaths } : {}) })) } : {}),
				...(want.has("sessions") ? { sessionList: await this.listSessions() } : {}),
			};
		},
		"sync.exportSession": async ({ sessionId }) => {
			const live = await this.open(sessionId);
			const state = live.session.snapshotState();
			const meta = (await this.listSessions()).find((s) => s.id === sessionId);
			const now = new Date().toISOString();
			return { id: sessionId, ...(state.name ? { name: state.name } : {}), cwd: state.cwd, created: meta?.created ?? now, modified: meta?.modified ?? now, messages: state.messages.slice(-SEED_MESSAGES) };
		},
		"sync.import": async ({ bundle, overwrite }) => {
			const report = emptyReport();
			const replace = overwrite !== false;
			for (const g of Array.isArray(bundle.gateways) ? bundle.gateways : []) {
				try {
					const had = this.runtime.config.gateways().some((x) => x.id === g.id);
					if (had && !replace) {
						report.gateways.skipped.push({ id: g.id, reason: "exists" });
						continue;
					}
					await this.runtime.config.saveGateway(g);
					if (had) report.gateways.updated++;
					else report.gateways.added++;
				} catch (err) {
					report.gateways.skipped.push({ id: String(g?.id), reason: err instanceof Error ? err.message : String(err) });
				}
			}
			if (report.gateways.added || report.gateways.updated) {
				this.pi?.syncGateways();
				this.listener.gatewaysChanged();
			}
			if (bundle.settings) {
				const clean = cleanSyncSettings(bundle.settings);
				// Settings validate themselves; one bad field must not drop the others.
				for (const [k, v] of Object.entries(clean)) {
					try {
						await this.handlers["settings.set"]({ [k]: v } as Partial<HostSettings>);
					} catch {}
				}
				report.settings = true;
			}
			for (const p of Array.isArray(bundle.projects) ? bundle.projects : []) {
				if (typeof p?.path !== "string" || !existsSync(p.path) || !statSync(p.path).isDirectory()) {
					report.projects.skipped.push({ id: String(p?.path), reason: "dirNotFound" });
					continue;
				}
				const known = (await this.workspaces.list()).some((w) => workspaceId(w.path) === workspaceId(p.path));
				if (known) {
					report.projects.skipped.push({ id: p.path, reason: "exists" });
					continue;
				}
				const extra = (p.extraPaths ?? []).filter((x) => existsSync(x));
				await this.workspaces.add(p.path, p.name, extra.length ? extra : undefined).catch(() => {});
				report.projects.added++;
			}
			for (const s of Array.isArray(bundle.sessions) ? bundle.sessions : []) {
				if (typeof s?.id !== "string" || !Array.isArray(s.messages)) continue;
				const done = await this.syncLedger.get(s.id);
				if (done) {
					report.sessions.skipped.push({ id: s.id, reason: "exists" });
					continue;
				}
				try {
					// The original folder usually does not exist on another machine; the chat then lands in the default one.
					const dir = s.cwd && existsSync(s.cwd) && statSync(s.cwd).isDirectory() ? s.cwd : this.cwd;
					await this.workspaces.add(dir);
					const live = await this.attach((init) => this.needPi.create({ ...init, cwd: normalizeDir(dir), history: s.messages.slice(-SEED_MESSAGES) }));
					if (s.name) live.session.setName(s.name);
					await this.syncLedger.set(s.id, live.session.id);
					await this.closeSession(live.session.id);
					report.sessions.added++;
				} catch (err) {
					report.sessions.skipped.push({ id: s.id, reason: err instanceof Error ? err.message : String(err) });
				}
			}
			if (report.sessions.added) this.listener.sessionsChanged();
			return report;
		},

		"kb.list": () => this.runtime.knowledge.list(),
		"kb.create": (p) => this.runtime.knowledge.create(p),
		"kb.update": ({ id, ...patch }) => this.runtime.knowledge.update(id, patch),
		"kb.delete": async ({ id }) => {
			await this.runtime.knowledge.delete(id);
			return null;
		},
		"kb.documents": ({ id }) => this.runtime.knowledge.documents(id),
		"kb.ingest": ({ id, title, text }) => this.runtime.knowledge.ingest(id, title.trim() || "i18n:kbUntitled", text),
		"kb.removeDocument": async ({ id, documentId }) => {
			await this.runtime.knowledge.removeDocument(id, documentId);
			return null;
		},
		"kb.search": ({ id, query, topK }) => this.runtime.knowledge.search(id, query, topK),
		"kb.stores": () => [...this.runtime.plugins.stores.keys()],

		"plugin.list": () => this.runtime.plugins.list(),
		"plugin.compatibility": () => this.runtime.plugins.compatibility(),
		"snapshot.export": async ({ sessionId, includeFiles }) => {
			if (!(await this.sessionExists(sessionId))) throw new AppError("snapshotNoSession");
			const live = await this.open(sessionId);
			const state = live.session.snapshotState();
			const { files, skipped } = includeFiles ? await collectFiles(state.cwd) : { files: [], skipped: [] };
			const name = state.name?.trim() || undefined;
			const data = packBundle({ v: SNAPSHOT_VERSION, ...(name ? { name } : {}), createdAt: Date.now(), from: hostname(), messages: state.messages, files });
			const path = await saveSnapshotFile(join(homedir(), "Downloads"), snapshotSlug(name), data);
			return { path, messages: state.messages.length, files: files.length, skipped: skipped.length };
		},
		"snapshot.import": async ({ data, dir }) => {
			const bundle = unpackBundle(data);
			const wanted = dir?.trim();
			const target = wanted ? normalizeDir(wanted) : join(homedir(), "Documents", "Bambao Snapshots", `${snapshotSlug(bundle.name)}-${Date.now().toString(36)}`);
			await mkdir(target, { recursive: true });
			await writeFiles(target, bundle.files);
			await this.workspaces.add(target);
			const live = await this.attach((init) => this.needPi.create({ ...init, cwd: normalizeDir(target), history: bundle.messages }));
			live.session.setName(bundle.name ? `${bundle.name} (snapshot)` : "Snapshot");
			this.listener.sessionsChanged();
			return this.snapshot(live);
		},
		"share.create": async (input) => {
			const scope = input?.scope;
			const exists =
				scope?.kind === "workspace" ? (await this.workspaces.list()).some((w) => w.id === scope.workspaceId) : scope?.kind === "session" ? await this.sessionExists(scope.sessionId) : false;
			if (!exists) throw new AppError("shareInvalid", { field: "scope" });
			return this.shares.store.create(input);
		},
		"share.list": () => this.shares.store.list(),
		"share.update": (input) => this.shares.store.update(input),
		"share.revoke": ({ id }) => this.shares.store.revoke(id),
		"share.whoami": (_params, caller) => {
			if (!isShareIdentity(caller?.identity)) throw new AppError("shareForbidden", { method: "share.whoami" });
			const grant = this.shares.grantOf(caller.identity.share.grantId);
			if (!grant) throw new AppError("shareRevoked", { id: caller.identity.share.grantId });
			return viewOf(grant);
		},
		"plugin.install": (params) => this.runtime.plugins.install(params),
		"plugin.setEnabled": ({ id, enabled }) => this.runtime.plugins.setEnabled(id, enabled),
		"plugin.reload": ({ id }) => this.runtime.plugins.reload(id),
		"plugin.scan": () => this.runtime.plugins.scan(),
		"plugin.remove": async ({ id }) => {
			await this.runtime.plugins.remove(id);
			if (id.startsWith("directory:")) await this.pluginMarket.forget(id.slice("directory:".length));
			return null;
		},
		"pluginMarket.installed": () => this.pluginMarket.installed(),
		"pluginMarket.install": ({ name, version }) => this.pluginMarket.install(name, version),
		"pluginMarket.check": () => this.pluginMarket.check(),
		"pluginMarket.local": ({ name }) => this.pluginMarket.local(name),
		"pluginMarket.publish": (params) => this.pluginMarket.publish(params),
		"panel.link": () => ({ id: issuePanelTicket() }),
		"plugin.call": async ({ plugin, method, params }) => {
			const handler = this.runtime.plugins.rpcs.get(`${plugin}/${method}`);
			if (!handler) throw new AppError("pluginMethodNotFound", { plugin, method });
			const isObject = params !== null && typeof params === "object" && !Array.isArray(params);
			return (await handler(isObject ? (params as Record<string, unknown>) : {})) ?? null;
		},
	};
}
