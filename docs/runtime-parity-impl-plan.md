# Runtime parity: implementation plan

Status: 2026-12-16. Implements `docs/runtime-parity-design.md` and the approved mockups in `docs/mockups/runtime-parity.html` (screens 01 to 10). Naming: always **隐私面罩** (never 遮罩).

## 0. Before anyone starts

- The working tree has unrelated uncommitted edits in `apps/server/src/main.ts`, `apps/server/src/tunnel.ts`, `apps/web/src/lib/client.ts`, `apps/web/test/clientWatchdog.test.ts`, `packages/core/src/agent/pi/pi-runtime.ts`, `packages/core/src/host.ts`, `packages/core/src/usage.ts`, `packages/core/test/usage.test.ts`, `plugins/ssh/*`. Do not revert, reformat or commit them.
  - `host.ts` hunks: line 76 (import), 288-296 (`usageLedger`), 761-798 (`recordTurn` / `usedModel` inside `attach()`), 1776-1780 (`usage.stats`). Patch around them.
  - `pi-runtime.ts` changes only at 467-472 (`collectUsage`). Leave it alone.
  - Nobody touches `apps/web/src/lib/client.ts`. Web code calls new RPCs through the existing `call((c) => c.rpc(...))` helper in `store.ts`.
- Only workstream M may add npm dependencies (`pnpm-lock.yaml` is shared).
- Nobody commits. The owner reviews and commits.

## 1. Foundation (workstream F, lands first)

### 1.1 Protocol

New `packages/protocol/src/parity.ts`, re-exported from `index.ts` (`export * from "./parity.ts";` near line 10):

```ts
import type { RuntimeKind, McpServerSpec } from "./index.ts";

/** Per-chat context handling. "freehand" is PI only. */
export type ContextMode = "auto" | "freehand";
export type ParitySupport = "full" | "partial" | "none";
/** "remote" is a chat driven on another device (follows that device's settings). */
export type ParityTarget = RuntimeKind | "remote";
export type ParityFeature =
	| "autoCompaction" | "compactThreshold" | "manualCompact" | "contextMode"
	| "modePrompt" | "modeTools" | "veil" | "skillsNative" | "mcp"
	| "rewind" | "fork" | "deleteMessage" | "steer" | "contextBreakdownExact"
	| "subscriptionLogin";

export const RUNTIME_PARITY: Record<ParityFeature, Record<ParityTarget, ParitySupport>> = {
	autoCompaction:        { pi: "full", "claude-code": "full", codex: "full", opencode: "full", acp: "partial", remote: "none" },
	compactThreshold:      { pi: "full", "claude-code": "partial", codex: "full", opencode: "full", acp: "partial", remote: "none" },
	manualCompact:         { pi: "full", "claude-code": "full", codex: "full", opencode: "full", acp: "partial", remote: "none" },
	contextMode:           { pi: "full", "claude-code": "none", codex: "none", opencode: "none", acp: "none", remote: "none" },
	modePrompt:            { pi: "full", "claude-code": "full", codex: "full", opencode: "full", acp: "partial", remote: "none" },
	modeTools:             { pi: "full", "claude-code": "full", codex: "partial", opencode: "full", acp: "partial", remote: "none" },
	veil:                  { pi: "full", "claude-code": "full", codex: "full", opencode: "partial", acp: "none", remote: "none" },
	skillsNative:          { pi: "full", "claude-code": "full", codex: "full", opencode: "full", acp: "none", remote: "none" },
	mcp:                   { pi: "full", "claude-code": "full", codex: "full", opencode: "full", acp: "full", remote: "none" },
	rewind:                { pi: "full", "claude-code": "full", codex: "none", opencode: "none", acp: "none", remote: "none" },
	fork:                  { pi: "full", "claude-code": "full", codex: "none", opencode: "none", acp: "none", remote: "none" },
	deleteMessage:         { pi: "full", "claude-code": "none", codex: "none", opencode: "none", acp: "none", remote: "none" },
	steer:                 { pi: "full", "claude-code": "full", codex: "full", opencode: "full", acp: "none", remote: "none" },
	contextBreakdownExact: { pi: "full", "claude-code": "partial", codex: "none", opencode: "none", acp: "none", remote: "none" },
	subscriptionLogin:     { pi: "full", "claude-code": "none", codex: "none", opencode: "none", acp: "none", remote: "none" },
};

export const RUNTIME_LABEL: Record<RuntimeKind, string> = { pi: "PI", "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", acp: "ACP" };
export function paritySupport(target: ParityTarget, feature: ParityFeature): ParitySupport;
/** Runtimes with full or partial support, display order pi, claude-code, codex, opencode, acp. Drives "仅 PI、Claude Code 支持". */
export function supportedRuntimes(feature: ParityFeature): RuntimeKind[];

/** Keys of the launch policy; carried by `policy_pending`. */
export type LaunchPolicyKey = "autoCompaction" | "compactPercent" | "mode" | "veil" | "skills" | "mcp";

/** One server found in another tool's config (MCP import, screen 08). */
export interface McpImportCandidate {
	source: "claude-code" | "claude-project" | "codex" | "opencode" | "pi";
	/** Display path, `~` shortened. */
	sourcePath: string;
	name: string;
	spec: McpServerSpec;
	/** Display line, e.g. "npx @playwright/mcp" or the URL. */
	summary: string;
	/** A Bambao server with this name exists already ("已存在"). */
	exists: boolean;
}
```

`RUNTIME_PARITY` is the label source only; behaviour comes from capabilities. Reconcile in F2.

Edits to `packages/protocol/src/index.ts`:
- `RuntimeCapabilities` (line 192): optional `contextModes?: ContextMode[]` (absent = `["auto"]`).
- `SessionEvent` (line 101): add `{ type: "policy_pending"; keys: LaunchPolicyKey[] }` and `{ type: "context_mode_changed"; mode: ContextMode }`.
- `SessionSnapshot` (line 707): `contextMode?: ContextMode`.
- `RpcMethods`: `"session.create"` (line 1905) params gain `contextMode?: ContextMode`; new `"session.setContextMode": { params: { sessionId: string; mode: ContextMode }; result: null }`.
- `HostSettings.autoCompaction` (line 611): doc comment says all runtimes, mirrored to PI settings.json.
- `packages/protocol/src/errors.ts`: code `contextModeUnsupported`.

### 1.2 Plugin SDK (`packages/plugin-sdk/src/index.ts`)

```ts
export interface PolicyRequest { sessionId?: string; runtime: RuntimeKind; cwd: string; }
export interface ModePolicy {
	id: string; title: string;
	compose: "append" | "replace" | "strict";
	/** Mode body (markdown). Runtimes compose it with their own host prompt. */
	prompt: string;
	/** Canonical PI tool names; empty = no restriction. */
	tools: string[];
}
export interface VeilPolicy {
	/** Redaction on (隐私面罩 启用脱敏). */
	enabled: boolean;
	/** `http://127.0.0.1:<port>` of the running VeilRelay, or null. */
	relayBaseUrl: string | null;
}
export interface PolicyContribution {
	mode?: ModePolicy | null;
	veil?: VeilPolicy;
	/** Absolute skill folders (each holds a SKILL.md). Concatenated across plugins, de-duplicated by folder name. */
	skillDirs?: string[];
}
export type PolicyContributor = (req: PolicyRequest) => PolicyContribution | undefined | Promise<PolicyContribution | undefined>;
// PluginContext (line 370):
policy: { contribute(fn: PolicyContributor): void; changed(): void };
```

### 1.3 Plugin host (`packages/core/src/plugin-host.ts`)

- `Registration` (~line 118): `policies: PolicyContributor[]`, initialised in `activate()` (line 519).
- ctx: `policy.contribute` pushes to `reg.policies`; `policy.changed()` calls `this.onPolicyChanged()`.
- New public `onPolicyChanged: () => void = () => {}` (wired by host) and `async collectPolicy(req): Promise<PolicyContribution>`: same timeout/catch pattern as `runProvider` (line 328); merge in plugin order, later `mode`/`veil` wins, `skillDirs` concatenated.
- Disabling or reloading a plugin calls `onPolicyChanged()`.

### 1.4 Launch policy (new `packages/core/src/agent/launch-policy.ts`)

```ts
export interface LaunchPolicy {
	autoCompaction: boolean;
	/** 1..100, percent of the context window. */
	compactPercent: number;
	mode: ModePolicy | null;
	veil: VeilPolicy;
	skillDirs: string[];
	mcpServers: UserMcpServer[];
}
export const NO_VEIL: VeilPolicy = { enabled: false, relayBaseUrl: null };
export function computeLaunchPolicy(input: { autoCompaction: boolean; compactPercent: number; contribution: PolicyContribution; mcpServers: UserMcpServer[] }): LaunchPolicy;
/** Keys whose value differs (stable JSON compare; skillDirs and mcpServers order-insensitive). */
export function diffPolicy(a: LaunchPolicy, b: LaunchPolicy): LaunchPolicyKey[];
export const VEIL_UPSTREAMS = {
	anthropic: "https://api.anthropic.com",
	"chatgpt-codex": "https://chatgpt.com/backend-api/codex",
	openai: "https://api.openai.com/v1",
} as const;
export type VeilUpstream = keyof typeof VEIL_UPSTREAMS;
/** `${relayBaseUrl}/__veil/${key}` when veil enabled and relay running, else null. */
export function veilBaseUrl(policy: LaunchPolicy, key: VeilUpstream): string | null;
/** `mcp_call` opens every `mcp__*` tool; exit_plan_mode is always allowed. */
export function modeAllows(tools: readonly string[], canonicalName: string): boolean;
```

New `packages/core/src/agent/policy-coordinator.ts`:

```ts
export type PolicyApplyResult = { live: LaunchPolicyKey[]; nextTurn: LaunchPolicyKey[]; unsupported: LaunchPolicyKey[] };
export class PolicyCoordinator {
	constructor(deps: { settings: () => { autoCompaction: boolean; compactPercent: number }; plugins: PluginHost; emit: (sessionId: string, e: SessionEvent) => void });
	current(sessionId: string | undefined, runtime: RuntimeKind, cwd: string): Promise<LaunchPolicy>;
	/** After attach: remember the policy and set gate.modeTools. */
	track(id: string, live: { session: RuntimeSession; gate: PermissionGate }): Promise<void>;
	untrack(id: string): void;
	/** Debounced 150 ms: recompute every tracked session; call session.applyPolicy, set gate.modeTools; emit policy_pending when nextTurn is non-empty. */
	invalidate(): void;
}
```

### 1.5 Core types (`packages/core/src/agent/types.ts`)

- `SessionInit` (line 96): `policy?: (sessionId: string) => Promise<LaunchPolicy>;` (called every time a runtime (re)starts its process; `ResumeInit` inherits).
- `RuntimeSession` (line 155): `applyPolicy?(next, changed): PolicyApplyResult;` (absent = all unsupported), `contextMode?(): ContextMode;`, `setContextMode?(mode): Promise<void>;`.

Contract for external runtimes: on `applyPolicy` store `next` as `pendingPolicy`; at the top of `prompt()`, when not streaming and `pendingPolicy` is set, stop the process and start again resuming the same thread; `start()` reads `await init.policy(id)`; a steer never restarts.

### 1.6 Permission gate (`packages/core/src/permission-gate.ts`)

Field `modeTools: readonly string[] | undefined`. In `evaluate()` (line 139), right after the worktree guard (141-143), before the unattended branch:

```ts
if (this.modeTools?.length && !modeAllows(this.modeTools, toolName))
	return { block: true, reason: `Blocked: the active mode only allows these tools: ${this.modeTools.join(", ")}. "${toolName}" is not one of them; do the task without it.` };
```

Runs in bypass/auto/unattended too. Bus tools are covered (cc-session.ts:208, opencode-session.ts:233).

### 1.7 Host wiring (`packages/core/src/host.ts`, F only)

- `this.policies = new PolicyCoordinator(...)`; settings = `config.get().autoCompaction ?? this.pi?.autoCompaction() ?? true` and `this.compactPercent()` (line 1443); emit = `(id, e) => this.listener.event(id, e)`; `this.runtime.plugins.onPolicyChanged = () => this.policies.invalidate()`.
- `attach()` (line 740): pass `policy: (sid) => this.policies.current(sid, kind, cwd)` in the init (line 816); optional `kind` param defaulting to `"pi"` (callers: 704, 883, 1357, 1374, 1542). After `this.live.set` (833): `void this.policies.track(started.id, live)`. Do not touch lines 761-798.
- `closeSession`: `untrack`. `reloadSessions()` (line 717): `invalidate()` first.
- `settings.set` (line 1737): after the autoCompaction block and the compactPercent write (1764) call `invalidate()`; persist `autoCompaction` in Bambao config; keep `session.setAutoCompaction?.()` loop for PI.
- `hostSettings()` (line 1432): read `autoCompaction` from config first.
- `snapshot()` (line 1149): `contextMode: live.session.contextMode?.() ?? "auto"`.
- `session.create` (line 1497): `contextMode === "freehand"` → `setContextMode` or throw `contextModeUnsupported`.
- New `"session.setContextMode"` handler; emits `context_mode_changed`.

### 1.8 Share policy

Add `"session.setContextMode"` to the `operate` set in `packages/core/src/share/policy.ts` (line 14); `share-policy.test.ts` must stay green.

### 1.9 Config (`packages/core/src/config.ts`)

`autoCompaction?: boolean` in `BambaoConfig` (normalise ~line 126, `EMPTY` line 87), `setAutoCompaction(v)` next to `setCompactPercent` (line 179).

### 1.10 Plugin contributors (F)

- `plugins/modes/src/index.ts`: `ctx.policy.contribute(async (req) => ({ mode: toPolicy(modeFor(await read(), req.sessionId)) }))` (`toPolicy` maps `AgentMode` to `ModePolicy` via `bodyOf(mode)`; null when no mode or empty body); `ctx.policy.changed()` in `changed()` (line 82). PI `before_agent_start` path unchanged.
- `plugins/skills/src/index.ts`: `ctx.policy.contribute(async () => ({ skillDirs: enabled shipped + own skills' baseDir }))`, same list as `resources_discover` (line 87).
- Veil contributes in V; until then `NO_VEIL`.

### 1.11 Foundation tests

New: `packages/core/test/launch-policy.test.ts`, `permission-gate-mode.test.ts`, `plugin-policy.test.ts` (modelled on `plugin-neutral.test.ts`), `policy-coordinator.test.ts`. Extend: `plugins/modes/test/store.test.ts` (`toPolicy`), `packages/core/test/config.test.ts`. Green: `share-policy.test.ts`.

Exit: `pnpm typecheck` and `pnpm test` green; only behaviour change is the gate whitelist and `autoCompaction` persisted in Bambao config.

## 2. Parallel workstreams

Each runtime implements `applyPolicy`, reads `init.policy` at every process start, and applies `pendingPolicy` with restart and resume in `prompt()`.

### A. Claude Code (`packages/core/src/agent/claude-code/*`; new `cc-policy.ts`, `cc-skills-plugin.ts`)

- Compaction: `options.settings = { autoCompactEnabled }` (sdk.d.ts:2264, 9569); live via `q.applyFlagSettings({ autoCompactEnabled })` (sdk.d.ts:3020), like `setThinking` (cc-session.ts:619); threshold env `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` (next turn). Keep `gatewayWindowEnv`.
- Mode prompt: append/no mode keeps preset+append (line 235); replace = string of mode prompt + static context + cwd; strict = mode prompt + cwd. Next turn.
- Tools: filter `switches.tools` (line 224) by `nativeToolNames` (tool-map.ts:83). Next turn.
- Veil (native login only): `env.ANTHROPIC_BASE_URL = veilBaseUrl(policy, "anthropic")`; no token set. Next turn.
- Skills: generate `<dataDir>/runtimes/claude-code/skills-plugin/` with `.claude-plugin/plugin.json` `{ "name": "bambao", "version": "1" }` and `skills/<name>` junctions; `plugins: [{ type: "local", path }]` (sdk.d.ts:2073, 5852); live `q.reloadPlugins()` (sdk.d.ts:3170). Fallback `additionalDirectories` (sdk.d.ts:1568), marked unverified.
- MCP unchanged. Restart via `stopProcess()` (line 592) before `await this.start()` (line 430) when not running.
- Tests: new `cc-policy.test.ts`; extend `host-cc.test.ts`, `conformance-cc.test.ts`.

### B. Codex (`packages/core/src/agent/codex/*`; new `codex-policy.ts`)

- TOML: new top-level keys before the copied user config (line 232), user duplicates of those keys removed; pure `withPolicyKeys(userToml, keys)`.
- Compaction: `model_auto_compact_token_limit = floor(window * pct / 100)`; off = `window * 10`. Window from gateway model, else `context-windows.ts`, else last token-count notification.
- Mode: append → prepend to `developerInstructions` (line 278); replace/strict → `baseInstructions` on thread/start and resume. Verify names with `codex app-server generate-json-schema --out <scratch>`.
- Tools: whitelist → `[features]` toggles (`shell_tool`, `web_search`, `view_image`; verify); while a whitelist is active `policy()` (line 307) returns `approval: "untrusted"` so the gate answers every exec/patch. Partial.
- Veil: top-level `openai_base_url = veilBaseUrl(policy, ChatGPT ? "chatgpt-codex" : "openai")`, detect from copied `auth.json`; disable websocket responses if relevant.
- Skills: junctions `<CODEX_HOME>/skills/<name>` (home at line 205).
- Restart: reroute sequence from `setModel` (451-464) then `thread/resume`, triggered in `prompt()` (line 382).
- Tests: new `codex-policy.test.ts`; extend `codex-config.test.ts`, `host-codex.test.ts`.

### C. OpenCode (`packages/core/src/agent/opencode/*`; new `opencode-policy.ts`)

- MCP bug fix: `userMcpServers()` into `buildConfig().mcp` (line 191): local `{ type: "local", command: [cmd, ...args], environment, enabled: true }`, remote `{ type: "remote", url, headers, enabled: true }`.
- Compaction `compaction: { auto, buffer }`; mode `agent.build.prompt` / `system`; tools `permission` deny-* allow-list (server mode: extend `sessionPermissions`, line 67); veil `provider.<id>.options.baseURL` (partial); skills dir key. All UNVERIFIED: opencode is not installed here; verify against `https://opencode.ai/config.json` and keep unsupported fallbacks.
- Restart: dispose the spawned server and `start()` again (line 220), reopening the stored session (line 308).
- Tests: new `opencode-policy.test.ts`; extend `host-opencode.test.ts`, `opencode-server-mode.test.ts`.

### D. ACP (`packages/core/src/agent/acp/*`, new `acp-compaction.ts`, `test/support/fake-acp-agent.mjs`)

- Mode prompt: `systemPrompt: { mode: "override" | "append", ... }` on `session/new` only if the agent advertises it; otherwise hidden context (line 522), report partial.
- Compaction (Bambao-driven): after `agent_settled`, if `autoCompaction` and `used/size >= pct` (usage from acp-mapper.ts:217): hidden summary turn, new session (path of lines 338-344), `handoff` = summary, emit `compaction_start`/`compaction_end` reason threshold. Public `compact()` with the same flow. `compaction` capability `"none"` until a `usage_update` arrives.
- Tools: gate only (partial). Restart: `session/load` or hidden-context fallback.
- Tests: extend `acp-runtime.test.ts`; new `acp-policy.test.ts`.

### E. PI and FreeHand (`packages/core/src/agent/pi/*`; new `freehand.ts`, `freehand-extension.ts`)

- `applyPolicy`: `autoCompaction` (ignored while freehand), `compactPercent` live via `applyCompactPercent` (new: pass settings manager into `PiSessionOptions`). All keys live, no toast for PI.
- `PI_CAPABILITIES.contextModes = ["auto", "freehand"]`.
- Persistence: `appendCustomEntry("bambao.contextMode", { mode })`; `contextMode()` reads the newest on the branch; emit `context_mode_changed`.
- FreeHand controller per session (`PiRuntime.attach` line 385, loader line 316/324). Extension: `before_agent_start` writes `<dataDir>/runtimes/pi/<id>/context.md` (one block per entry, headed by message id) and adds a `freehand` turn-context section with instructions, the path, and a status line (context tokens / window, total in/out/cached, cost, elapsed). After bash `tool_execution_end`: re-read, diff, apply `appendContextEdit(id, replacement | null)`, `refreshContext()`. Malformed or unknown ids: rewrite the file from the real context and append an error note. System prompt never editable.
- While freehand: cancel `reason === "threshold"` compaction in `session_before_compact`, allow `"overflow"` only (verify hook shape, agent-session.d.ts:64).
- Do not touch pi-runtime.ts 467-472.
- Tests: new `freehand.test.ts`; extend `pi-session.test.ts`, `compaction.test.ts`; `conformance-pi.test.ts` green.

### V. Veil native routing (`plugins/veil/**`)

- `relay.ts` (route resolution ~324-357): prefix `/__veil/<key>/...` mapped with a duplicate of `VEIL_UPSTREAMS`, prefix stripped; auth headers pass through (only `HOP_BY_HOP`, line 66, dropped); `upstreamOverride` option for tests.
- `index.ts`: run the relay whenever redaction is on (`syncRelay`, line 137); `ctx.policy.contribute(() => ({ veil: { enabled, relayBaseUrl } }))`; `ctx.policy.changed()` in `apply()` (line 109).
- Tests: extend `plugins/veil/test/relay.test.ts`.

### M. MCP import and single source (`plugins/mcp/**`, `packages/core/src/agent/user-mcp.ts`, `apps/web/src/components/McpView.tsx`, new `McpImportDialog.tsx`)

- New `plugins/mcp/src/import.ts`: `~/.claude.json` (`mcpServers` + `projects[<cwd>].mcpServers`), project `.mcp.json` for known workspaces, `~/.codex/config.toml` `[mcp_servers.*]`, OpenCode `~/.config/opencode/opencode.json(c)` `mcp`, `~/.pi/agent/mcp.json` (reuse `readPiServers`, index.ts:49). `exists` when the name is in `servers.json`. TOML via `smol-toml`.
- RPCs `importScan` → `McpImportCandidate[]`; `importApply({ items })` re-reads, writes via `parseSpec`, then `ctx.reloadSessions()`.
- Forward PI `mcp.json` servers to non-PI runtimes (`registerMcpServer` when `bambaoExternal`).
- Web: "从其他工具导入" button (08a); dialog (08b) grouped by source with paths, existing rows disabled "已存在", footer "导入后由 Bambao 统一管理，所有 Agent 都能用。", 取消 / "导入 {n} 个".
- Tests: new `plugins/mcp/test/import.test.ts`; extend `packages/core/test/user-mcp.test.ts`.

### W. Web labels and hints (`apps/web` only, McpView excluded, never `lib/client.ts`)

`Badge` (ui.tsx:121): `muted` for 部分支持 / 估算, `sky` for 仅 PI. Per-component i18n dicts (zh + en). Labels from `supportedRuntimes` / `paritySupport` / `RUNTIME_LABEL`.

| Screen | File | Change |
|---|---|---|
| 01 | SettingsView.tsx | 部分支持 badge with tooltip on 自动压缩上下文 and 压缩阈值; hint "对所有 Agent 生效。Claude Code、Codex、OpenCode 的对话从下一轮开始生效。"; tooltip "ACP：需要对方 Agent 报告上下文用量才能自动压缩。远程设备：跟随对方设备的设置。Claude Code 的阈值最高为上下文窗口减 13k。" |
| 02 | RunSettings.tsx | 上下文模式 row: 仅 PI badge, 自动压缩 / FreeHand, hint "让模型自己整理上下文。适合能力强的模型。"; disabled when `!caps.contextModes?.includes("freehand")` with "仅 PI 支持，当前对话用的是 {agent}"; drafts pass `contextMode` to `session.create` |
| 03 | MessageList.tsx (893) | "仅 PI、Claude Code 支持" (rewind, fork), "仅 PI 支持" (delete) |
| 04 | ContextMeter.tsx (243), session-panel/Context.tsx (115, 275) | 估算 badge for non-PI or `contextEstimated`; compact disabled with "当前 Agent 不支持手动压缩" when `caps.compaction === "none"` |
| 05 | ModesView.tsx | 部分支持 + "工具限制对所有 Agent 生效。Codex 只能按类别限制；ACP 只能拦截需要授权的操作。" |
| 06 | VeilView.tsx | 部分支持 + "订阅登录的 Claude Code、Codex 也会经过隐私面罩。ACP 暂不支持。" |
| 07 | SubscriptionLogins.tsx | 仅 PI badge next to 订阅登录 |
| 09 | SkillsView.tsx | Banner "Skills 装一次，PI、Claude Code、Codex、OpenCode 都能直接用。ACP 通过提示词使用。" |
| 10 | lib/store.ts (event switch 427, mapping 643) | `policy_pending` → toast "设置已更新，下一轮开始生效" for non-PI only; `context_mode_changed` updates the session |
| errors | lib/errors.ts | `contextModeUnsupported` |

Tests: new `apps/web/test/parity.test.ts`, `policyToast.test.ts`; `runtimes.test.ts`, `draftAgent.test.ts` green.

## 3. File ownership (parallel phase)

| Owner | Files |
|---|---|
| F | packages/protocol/src/**, packages/plugin-sdk/src/index.ts, core host.ts, plugin-host.ts, permission-gate.ts, config.ts, share/policy.ts, agent/types.ts, launch-policy.ts, policy-coordinator.ts, plugins/modes/**, plugins/skills/** |
| A | packages/core/src/agent/claude-code/** |
| B | packages/core/src/agent/codex/** |
| C | packages/core/src/agent/opencode/** |
| D | packages/core/src/agent/acp/**, test/support/fake-acp-agent.mjs |
| E | packages/core/src/agent/pi/** |
| V | plugins/veil/** |
| M | plugins/mcp/**, agent/user-mcp.ts, pnpm-lock.yaml, web McpView.tsx, McpImportDialog.tsx |
| W | apps/web/src/** except lib/client.ts and M's files |

Tests follow their source. Nobody edits `apps/server/**`, `packages/core/src/usage.ts`, `plugins/ssh/**`, `apps/web/src/lib/client.ts`.

## 4. F2 cleanup (after all workstreams)

1. `plugins/modes/src/index.ts`: return early from `ctx.extension` when `(pi as any).bambaoExternal` (removes duplicate turn-context delivery, pi-facade.ts:108-117).
2. `plugins/skills/src/index.ts`: context provider (line 95) skips runtimes where `paritySupport(runtime, "skillsNative") === "full"`.
3. Reconcile `RUNTIME_PARITY` with what was verified.
4. `docs/runtime-parity-design.md`: 隐私遮罩 → 隐私面罩; status implemented.

## 5. Verification

- `pnpm typecheck` (`pnpm -r typecheck`), `pnpm test` (vitest, 30 s timeout); scoped `pnpm vitest run <file>`.
- Real-CLI conformance/host tests skip a missing CLI; `codex` is installed here, `opencode` is not.
- Manual: `pnpm dev:server`, `pnpm dev:web`; in a Claude Code chat change the mode, see the toast, send a message, the transcript resumes with the mode in effect.

## 6. Risks

- OpenCode keys unverified; Codex `baseInstructions` / `features.*` names to verify; ACP `systemPrompt` not standard.
- CC skills plugin is namespaced `bambao:<skill>`; fallback `additionalDirectories`.
- User `~/.claude/settings.json` `env` can override `ANTHROPIC_BASE_URL` in native mode.
- Windows: directory junctions for skill links.
- Each next-turn key restarts the external process once; debounce and diff limit this to real changes.
