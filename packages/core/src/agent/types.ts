// Runtime-neutral agent interfaces (docs/agent-runtime.md §3). Types only.
// PiRuntime (./pi/pi-runtime.ts) is the first implementation; the host keeps the session index and RPC.
import type {
	CanonicalToolKind,
	ChatMessage,
	GatewayChoice,
	RuntimeCapabilities,
	RuntimeHealth,
	RuntimeKind,
	CommandInfo,
	ContextMode,
	FreehandReport,
	ImageContent,
	LaunchPolicyKey,
	MessageRef,
	ModelInfo,
	ModelRef,
	PermissionMode,
	PromptDisposition,
	SessionEvent,
	SessionSnapshot,
	SessionStats,
	ThinkingLevel,
	ToolInfo,
	UsageStats,
} from "@bambao/protocol";
import type { GatewayConfig } from "@bambao/protocol";
import type { SubagentRuntime } from "@bambao/subagents";
import type { PermissionGate } from "../permission-gate.ts";
import type { UIBridge } from "../ui-bridge.ts";
import type { LaunchPolicy } from "./launch-policy.ts";
import type { PolicyApplyResult } from "./policy-coordinator.ts";

export type { CanonicalToolKind, GatewayChoice, RuntimeCapabilities, RuntimeHealth, RuntimeKind };

/** Identifies a persisted session of a given runtime. */
export interface SessionRef {
	runtime: RuntimeKind;
	/** Bambao session id. */
	id: string;
	/** The runtime's own session / thread id (equal to `id` for PI). */
	nativeId: string;
	/** Native transcript file, when the runtime keeps one (PI's session .jsonl). */
	path?: string;
	/** Working directory and name from the Bambao session index, for runtimes that cannot look them up themselves. */
	cwd?: string;
	name?: string;
}

/** A session found in a runtime's native storage, before Bambao opens it. */
export interface NativeSessionInfo {
	ref: SessionRef;
	name?: string;
	cwd: string;
	/** ISO timestamps. */
	created: string;
	modified: string;
	messageCount: number;
	firstMessage: string;
}

/** Bambao services an external runtime plugs into (docs §4, §5, §7). PI does not need them: it runs in-process. */
export interface RuntimeServices {
	bus: import("./bus/tool-bus.ts").ToolBus;
	relay: import("./relay/gateway-relay.ts").GatewayRelay;
	/** Plugin tools and context providers, seen through the neutral model (PiFacade for legacy plugins). */
	plugins: import("../plugin-host.ts").PluginHost;
	/** A configured gateway by id (read per request by the relay, so edits apply to running sessions). */
	gateway(id: string): import("./relay/gateway-relay.ts").RelayGateway | undefined;
	/** Bambao data directory. */
	dataDir: string;
	log: { info(m: string): void; warn(m: string): void };
}

/** How a session reports back to the host. The host builds one per session and passes it in `SessionInit`. */
export interface SessionHooks {
	/** The session exists and has its id, but its extensions are not bound yet (so UI requests may already name it). */
	created?(session: RuntimeSession): void;
	/** Every wire event in order, including `permission_mode_changed` emitted before the session returned (no `subscribe` caller exists yet). The same events also reach `subscribe` listeners. */
	event?(event: SessionEvent): void;
	/** Something that shows in the session list changed: a run started or settled, or the name changed. */
	sessionsChanged?(): void;
	/** Compaction replaced the context, so clients must rebuild their message list. */
	contextReplaced?(): void;
	/** A run settled (the session is idle again). */
	settled?(): void;
}

/**
 * Another machine's resources lent to a session that runs here: the agent keeps this machine's model login, but its files
 * and commands come from that machine's MCP endpoint. `url` and `token` are absent once the grant is gone (the session
 * was reopened later); the session then has no file or command tools at all, so it can never fall back to this disk.
 */
export interface PeerAccess {
	name: string;
	url?: string;
	token?: string;
}

/** Everything a runtime needs to start or resume a session. Bambao-owned services are shared, never duplicated. */
export interface SessionInit {
	/** Working directory of a new session; a resumed session takes it from its transcript (see `ResumeInit`). */
	cwd: string;
	/** Defaults to the runtime's native gateway. */
	gateway?: GatewayChoice;
	/** The single permission gate (§6). */
	permission: PermissionGate;
	/** The session's UI bridge for dialogs, statuses and widgets. */
	ui: UIBridge;
	/** The session's subagent runtime (a Bambao service the runtime wires in as a tool and restores from the transcript). */
	subagents?: SubagentRuntime;
	hooks?: SessionHooks;
	/** Messages shown before the session's own (a conversation continued from another runtime). */
	history?: ChatMessage[];
	/** Files and commands come from another machine (see `PeerAccess`); the runtime must not offer its own. */
	peer?: PeerAccess;
	/** The model the chat starts with, for runtimes that take it at creation (an agent on another machine). */
	model?: ModelRef;
	/**
	 * The launch policy (compaction, mode, veil, skills, MCP) for this session id. Call it every time the runtime (re)starts
	 * its process; absent means the runtime keeps its built-in defaults.
	 */
	policy?: (sessionId: string) => Promise<LaunchPolicy>;
	// Not yet modelled: the tool bus endpoint (§4) and the context composer (§5).
}

/** What `AgentRuntime.resume` needs: the working directory comes from the stored session. */
export type ResumeInit = Omit<SessionInit, "cwd">;

/** A user turn: text plus optional pictures. */
export interface UserInput {
	text: string;
	images?: ImageContent[];
	/** Model-facing context that is not shown as part of the user's message (e.g. a handoff from another runtime). */
	context?: string;
}

/** What `rewind` hands back for resubmission. `carried`: the resubmit starts over in the runtime, which does not hold these earlier messages. */
export type Rewound = UserInput & { carried?: ChatMessage[] };

/** The session `fork` made. `carried`: it starts over in the runtime, which does not hold these messages of the new chat. */
export type Forked = SessionRef & { editorText?: string; carried?: ChatMessage[] };

/** How a prompt is delivered: as a new turn, injected into the running turn, or queued after it. */
export type PromptDelivery = "send" | "steer" | "followUp";

/** The part of `SessionSnapshot` a runtime owns; the host adds permission mode, pending UI, statuses, widgets and subagents. */
export type RuntimeSnapshot = Pick<SessionSnapshot, "id" | "name" | "cwd" | "messages" | "model" | "thinkingLevel" | "availableThinkingLevels" | "isStreaming" | "queue">;

/** One agent runtime (PI in-process, Claude Code via its SDK, Codex via app-server, OpenCode via its server, ACP agents over stdio). */
export interface AgentRuntime {
	readonly kind: RuntimeKind;
	/** Installed? Which version? Logged in? */
	probe(): Promise<RuntimeHealth>;
	listModels(gateway: GatewayChoice): Promise<ModelInfo[]>;
	/** Every model the runtime can use: its own login's plus those of each gateway it can talk to (provider = gateway id). */
	listAllModels?(gateways: GatewayConfig[]): Promise<ModelInfo[]>;
	create(init: SessionInit): Promise<RuntimeSession>;
	resume(ref: SessionRef, init: ResumeInit): Promise<RuntimeSession>;
	/** Sessions in the runtime's native storage. */
	listNative(): Promise<NativeSessionInfo[]>;
	/** Removes a session's native transcript. */
	deleteNative(ref: SessionRef): Promise<void>;
	/** Token and cost totals across native sessions; `days` of 0 means all time. */
	collectUsage(days: number): Promise<UsageStats>;
	/** Stops what the runtime keeps across sessions (a shared server). */
	dispose?(): Promise<void>;
}

/** A live session of some runtime, speaking the wire protocol's events and message shapes. */
export interface RuntimeSession {
	/** Bambao session id. */
	readonly id: string;
	/** The runtime's own session / thread id. */
	readonly nativeId: string;
	readonly capabilities: RuntimeCapabilities;
	/** A turn is in progress. */
	readonly isStreaming: boolean;
	/** Working directory of the session (cheap; unlike `snapshotState()` it copies nothing). */
	readonly cwd: string;
	/** Where the session is stored right now (the path appears once the runtime has one). */
	ref(): SessionRef;

	/** Resolves once the runtime accepts the prompt; the run itself streams through `subscribe`. */
	prompt(input: UserInput, delivery: PromptDelivery): Promise<PromptDisposition>;
	abort(): Promise<void>;
	/** Resolves when the current run (if any) has settled. */
	waitForIdle(): Promise<void>;
	/** Runs a turn to completion (unattended runs): resolves when settled, rejects if the prompt fails. */
	run(input: UserInput): Promise<void>;
	/** Text of the last assistant reply. */
	lastReply(): string;

	setModel(model: ModelRef): Promise<void>;
	setThinking(level: ThinkingLevel): Promise<void>;
	setPermissionMode(mode: PermissionMode): Promise<void>;
	setName(name: string): void;
	setAutoCompaction?(enabled: boolean): void;
	/**
	 * A new launch policy for a live session; `changed` lists the keys that differ from the last one. Returns which keys
	 * took effect now, which wait for the next turn (the process restarts and resumes then), and which the runtime cannot
	 * apply. Absent means every key is unsupported. External runtimes store `next` as a pending policy and restart at the
	 * top of the next `prompt()` when not streaming; a steer never restarts.
	 */
	applyPolicy?(next: LaunchPolicy, changed: LaunchPolicyKey[]): PolicyApplyResult;
	/** How the context is handled right now; absent means "auto". */
	contextMode?(): ContextMode;
	/** Switches the context handling; only runtimes that list the mode in `capabilities.contextModes` implement it. */
	setContextMode?(mode: ContextMode): Promise<void>;
	/** What FreeHand did in this chat; null when it never ran in FreeHand. Absent on runtimes without FreeHand. */
	freehandReport?(): FreehandReport | null;
	/** Re-read tools and extensions after a plugin install or mode change. */
	refreshTools(): Promise<void>;

	/** Normalized transcript of the current context. */
	messages(): ChatMessage[];
	snapshotState(): RuntimeSnapshot;
	commands(): CommandInfo[] | Promise<CommandInfo[]>;
	/** Tools available to the model, with whether each is currently active. */
	tools(): ToolInfo[];
	usage(): SessionStats;
	/** Ask the runtime for the context figures it only reports on request (Claude Code's itemised /context), so the next `usage()` has them. Never rejects. */
	refreshUsage?(): Promise<void>;

	compact?(instructions?: string): Promise<void>;
	/** Branch back to the user message at or before `ref`; returns its content for resubmission. `text` replaces the message text (edit). */
	rewind?(ref: MessageRef, text?: string): Promise<Rewound>;
	/** Undo the last `rewind` when resubmitting failed before anything was added, so the message is not lost from the chat. */
	undoRewind?(): void;
	/** Drop a message (and the tool results tied to it) from the context. */
	deleteMessages?(ref: MessageRef): Promise<void>;
	/** Take a waiting message out of the steer / follow-up queue; `text` guards against a stale index. */
	unqueue?(kind: "steer" | "followUp", index: number, text: string): UserInput;
	/** Start a new session from `ref`; forking at a user message returns its text for the editor. */
	fork?(ref: MessageRef): Promise<Forked>;

	subscribe(listener: (event: SessionEvent) => void): () => void;
	dispose(): Promise<void>;
}
