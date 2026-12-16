# Runtime parity: PI-only labels, FreeHand context mode, shared MCP and skills

Status: implemented (2026-12-16), per `docs/runtime-parity-impl-plan.md` and the mockups in `docs/mockups/runtime-parity.html`.

Deviations from this design:

- Claude Code: the compaction threshold is applied, but the compact point Claude Code reports does not reflect it.
- OpenCode: the compaction threshold only works through a Bambao gateway (the native context window is unknown); the 隐私面罩 does not cover a ChatGPT-login chat; in shared-server mode only modes are applied.
- Codex: file edits cannot be switched off natively (the permission gate catches them); rerouting a ChatGPT-login chat is not verified.
- ACP: compaction is offered only after the agent sends `usage_update` (the web learns of it through `capabilities_changed`).
- MCP import dialog: adds loading and empty states and a toast, beyond the mockup.

## 1. FreeHand context mode (PI only)

Per-chat setting "上下文模式": 自动压缩 (default) / FreeHand.

- Only PI owns its history (`pi-session.ts` jsonl tree), so only PI (and the Gemini CLI / Antigravity providers on it) can offer it. Other runtimes show it disabled with "仅 PI 支持".
- Each turn, export the active context to an editable file with message ids. After the model's bash calls, diff the file and apply changes as `appendContextEdit(target, replacement|null)` (`pi-session.ts:364`). Malformed edits are reverted with an error note. The system prompt is not editable.
- Status line per turn via the `before_agent_start` turn-context bridge (`plugin-host.ts:471`): context tokens / window, total in/out/cached, cost, elapsed. Data from `SessionStats`; elapsed is new (agent_start to agent_settled).
- Auto-compaction off for that session (`setAutoCompaction`), with last-resort compaction only when the window would overflow.
- Stored per chat: PI chats are listed from jsonl, so keep the flag as a jsonl custom entry (or a session-index entry).
- Risk: the FreeHand paper reports lower-tier models do worse than first-party harnesses, so it is opt-in, never the default.

## 2. PI-only features and settings to label

Pattern: reuse `Badge` (ui.tsx:121) for a small "仅 PI" tag next to the label, plus a hint line where a reason helps. Per-message actions keep the disabled-with-tooltip pattern (MessageList.tsx:898) but say which runtimes support it.

| Where | Item | Real scope | Today |
|---|---|---|---|
| Settings | 订阅登录 (GatewaysView.tsx:309, SubscriptionLogins.tsx:21) | PI only | no "仅 PI" |
| Settings | PI 插件市场 tab (SettingsView.tsx:1013) | PI only (to confirm) | name says PI |
| Settings | 默认模型 新对话 (DefaultModelsSettings.tsx:30) | PI only | already "（PI）" |
| Chat | 删除消息 (MessageList.tsx:893) | PI only | "当前 Agent 不支持" |
| Chat | 编辑 / 重试 / 分叉 | PI and Claude Code | "当前 Agent 不支持" |
| Chat | 压缩上下文 button (ContextMeter.tsx:243, session-panel/Context.tsx:275) | not ACP / remote | shown, then fails with a generic error |
| Chat | Context breakdown (session-panel/Context.tsx:115) | exact on PI, estimate elsewhere | not labelled as estimate |
| Chat | 插队 send mode (Composer.tsx:870) | not ACP | silently becomes 排队 |
| Groups | 共享文件夹工具 | PI members only | doc only |
| Groups | 机器人 思考 field | PI only | already hinted |
| Subagents | CLI runner options | PI only | already hinted |
| New | 上下文模式 FreeHand | PI only | new |

Decision 2026-12-16: 自动压缩, 压缩阈值, 模式 and 隐私面罩 are NOT to be labelled PI-only; they must work on every runtime (section 4).

## 4. Four settings on every runtime

Common rule: external CLIs read these at launch, so a change applies to a live external chat by restarting its process at the next turn boundary and resuming the same thread (CC `stopProcess` resume path cc-session.ts:585; Codex cold `thread/resume`; OpenCode server restart). The chat shows "下一轮生效".

### 自动压缩 and 压缩阈值 (percent of window)

| Runtime | Off | Threshold | Live? |
|---|---|---|---|
| PI | existing | existing (pi/compaction.ts) | yes |
| Claude Code | `settings.autoCompactEnabled:false`, live via `query.applyFlagSettings` (sdk.d.ts:3020) | env `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` (capped at window minus 13k, can only lower) | off: live; threshold: restart |
| Codex | no real off switch: set `model_auto_compact_token_limit` above the window | `model_auto_compact_token_limit = window * pct` | restart |
| OpenCode | `compaction.auto:false` | `compaction.buffer = (100 - pct)%` | restart |
| ACP | no standard field. Bambao-driven: when `usage_update` reports context over the threshold, ask the agent for a summary and continue in a new session with it as hidden context (same path as acp-session.ts:320 resume fallback) | same | needs the agent to send `usage_update`; otherwise unavailable, labelled |
| Remote device | follows the other device's settings | | labelled |

Today none of this is passed: cc-window.ts only runs in gateway mode, Codex/OpenCode configs have no compaction keys, `compactPercent` is read by PI only.

### 模式 (prompt compose + tool whitelist)

Today outside PI the mode text arrives as turn context, replace/strict cut nothing, and the whitelist is not enforced at all (pi-facade.ts:108, :176).

Prompt:
- CC: append → `systemPrompt.append`; replace/strict → `systemPrompt: string` (restart).
- Codex: append → `developerInstructions`; replace/strict → `baseInstructions` (new or cold-resumed thread).
- OpenCode: `agents.<name>.system`.
- ACP: `session/new.systemPrompt {mode: append|override}`; override only if the agent declares it, else append and label.

Tool whitelist (PI names mapped through tool-map.ts):
- CC: `tools: [...]` (real base set, sdk.d.ts:1678).
- OpenCode: `permissions` deny "*" then allow each.
- Codex: no general whitelist; turn off `features.shell_tool`, `web_search`, `view_image` by mapping. Partial.
- Enforcement backstop for every runtime: `PermissionGate.evaluate` (permission-gate.ts:139) denies tools outside the active mode. Covers PI, CC native tools and all bus tools fully. For Codex, while a mode with a whitelist is active, use an approval policy that sends requests to the gate (the gate answers automatically, no user prompt). ACP: only what the agent asks permission for. Labelled partial.

### 隐私面罩 (Veil)

Today non-PI runtimes are masked only on a Bambao gateway; native subscription login goes straight to the vendor.

Plan: route native-login traffic through the existing local `VeilRelay` (plugins/veil/src/proxy/relay.ts), which already redacts and forwards client auth headers.
- CC: `ANTHROPIC_BASE_URL` → relay, upstream `https://api.anthropic.com`. Verified in the CLI binary: the OAuth bearer follows a custom base URL. Relay must pass `Authorization` and `anthropic-beta` through. Caveats: a few first-party features refuse non-anthropic hosts; the user's `~/.claude/settings.json` `env` can override (docs/agent-runtime.md:452).
- Codex: `-c openai_base_url=<relay>`, upstream `https://chatgpt.com/backend-api/codex` for ChatGPT login or `https://api.openai.com/v1` for API keys. Verified in codex-rs source.
- OpenCode: `providers.<id>.settings.baseURL`. With ChatGPT login not verified.
- ACP: no generic way (per-agent env). Labelled.
- Toggling Veil restarts external chats at the next turn.

## 3. One install of MCP and skills for every runtime

Decision 2026-12-16: Bambao is the only source; other tools' installs come in by one-click import.

Principle: Bambao's own MCP and skills settings are the single source. Each runtime gets them through its native channel. Existing installs in other tools are brought in with a one-click import, not read live.

### MCP

| Runtime | Today | Change |
|---|---|---|
| PI | native | none |
| Claude Code | `mcpServers` + `strictMcpConfig` (cc-session.ts:226) | none (strict keeps Bambao the single source) |
| Codex | per-session config.toml (codex-session.ts:204) | none |
| OpenCode | only `bambao` (opencode-session.ts:185) | **bug**: add `userMcpServers()` to `OPENCODE_CONFIG_CONTENT.mcp` |
| ACP | `session/new.mcpServers` | none |

Plus:
- Forward servers from PI's own `~/.pi/agent/mcp.json` to other runtimes too (today only PI sees them), or import them.
- New import: `~/.claude.json` mcpServers, project `.mcp.json`, `~/.codex/config.toml` mcp_servers, opencode.json mcp. Same flow as skills external import (plugins/skills/src/external.ts).
- Out of scope here: peer (remote device files) MCP is limited to CC and Codex (peer.ts:8).

### Skills

| Runtime | Today | Change |
|---|---|---|
| PI | native (`resources_discover.skillPaths`) | none |
| Claude Code | prompt index; native `~/.claude/skills` only outside gateway mode | native: pass Bambao skills via SDK `plugins: [{type:"local", path}]` with a generated plugin dir (to verify) |
| Codex | prompt index; per-session CODEX_HOME hides `~/.codex/skills` | native: link enabled skills into `$CODEX_HOME/skills` before launch (to verify) |
| OpenCode | prompt index | native skill dir via config (to verify) |
| ACP | prompt index | unchanged |

Import from `~/.claude/skills`, `~/.codex/skills`, `~/.agents/skills` already exists (external.ts:9).
