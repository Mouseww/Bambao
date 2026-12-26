// 问一下 (/btw): a side thread in the right-hand panel, run by its own small agent. Questions are answered from the
// conversation as it is now; the agent may draft a message for the main agent or a subagent, which is sent only when the
// user approves it here. Nothing is added to the conversation unless the user puts it in the composer or approves a draft.
import { ASK_PROPOSAL_MAX_CHARS, type AskAction, type AskProposal, type AskTurn, type ModelInfo } from "@bambao/protocol";
import clsx from "clsx";
import { ArrowUp, Check, Copy, Lock, RefreshCw, Send, Square, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { askDrafts, clearAsk, decideProposal, loadAsk, newMessagesSince, pickAskModel, pickAskThinking, relayToMain, sendAsk, stopAsk, undoClearAsk, useAsk } from "../lib/ask.ts";
import { copyToClipboard } from "../lib/clipboard.ts";
import { localizeError } from "../lib/errors.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { call, openSettings, useStore } from "../lib/store.ts";
import { AskWatchPanel } from "./AskWatch.tsx";
import { Markdown } from "./Markdown.tsx";

const M = defineMessages({
	zh: {
		scope: "基于当前对话回答 · 不会改文件 · 发给其他 Agent 的消息要你确认",
		scopeWatch: "正在托管：指令直接发给主代理，不再逐条确认 · 权限请求仍由你决定",
		clear: "清空",
		cleared: "已清空 {n} 轮问答",
		undo: "撤销",
		placeholder: "追问…",
		placeholderEmpty: "问关于这段对话的任何事…",
		answering: "回答中…",
		send: "发送",
		stop: "停止",
		copy: "复制",
		copied: "已复制",
		relay: "转告主对话（只写需要它知道的内容，你确认后才发）",
		relaying: "正在整理要转告的内容…",
		basedOn: "基于前 {n} 条消息",
		updated: "对话有 {n} 条新消息，下次提问会用最新内容",
		examples: "问关于这段对话的任何事，例如：",
		ex1: "到现在为止做了什么？",
		ex2: "改了哪些文件？",
		ex3: "还有什么没做完？",
		noModel: "“问一下”需要直接调用一个模型，请先配置一个 AI 网关。",
		toGateways: "去配置",
		unsaved: "没能保存，重开后会丢失",
		stopped: "已停止",
		timeout: "回答超时",
		failed: "回答失败：{error}",
		model: "回答用的模型（只影响这里）",
		defaultModel: "跟随默认模型",
		effort: "思考强度（只影响问一下）",
		autoEffort: "自动",
		thinking: "思考",
		off: "关闭", minimal: "极简", low: "低", medium: "中", high: "高", xhigh: "超高", max: "最高",
		actStatus: "查看了子代理进度",
		actStatusOne: "查看了子代理 {id} 的进度",
		actAskMain: "向主对话提了一个问题",
		actAskSub: "向子代理 {id} 提了一个问题",
		actMain: "拟了一条给主对话的消息",
		actSub: "拟了一条给子代理 {id} 的消息",
		toMain: "给主对话的消息",
		toSub: "给子代理 {agent} 的消息",
		approve: "发送",
		reject: "不发送",
		sending: "发送中…",
		sentTo: "已发送",
		rejected: "已选择不发送",
		deliverFailed: "没发出去：{error}",
		pendingHint: "还没发出，你确认后才会发",
		tooLong: "最多 {n} 个字",
	},
	en: {
		scope: "Answers from this conversation · never changes files · messages to other agents need your approval",
		scopeWatch: "In charge: instructions go to the main agent without asking you · permission prompts stay yours",
		clear: "Clear",
		cleared: "Cleared {n} questions",
		undo: "Undo",
		placeholder: "Ask a follow-up…",
		placeholderEmpty: "Ask anything about this conversation…",
		answering: "Answering…",
		send: "Send",
		stop: "Stop",
		copy: "Copy",
		copied: "Copied",
		relay: "Tell the main agent (writes only what it needs; sent after you approve)",
		relaying: "Writing what to pass on…",
		basedOn: "Based on the first {n} messages",
		updated: "{n} new messages in the conversation; the next question uses them",
		examples: "Ask anything about this conversation, for example:",
		ex1: "What has been done so far?",
		ex2: "Which files changed?",
		ex3: "What is left to do?",
		noModel: "Ask calls a model directly; add an AI gateway first.",
		toGateways: "Set up",
		unsaved: "Not saved; it will be gone after a restart",
		stopped: "Stopped",
		timeout: "Timed out",
		failed: "Failed: {error}",
		model: "Model for answers here (only affects this panel)",
		defaultModel: "Follow the default model",
		effort: "Thinking effort for Ask only",
		autoEffort: "Auto",
		thinking: "Thinking",
		off: "Off", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "X-High", max: "Max",
		actStatus: "Checked the subagents' progress",
		actStatusOne: "Checked the progress of subagent {id}",
		actAskMain: "Asked the main agent a question",
		actAskSub: "Asked subagent {id} a question",
		actMain: "Drafted a message for the main agent",
		actSub: "Drafted a message for subagent {id}",
		toMain: "Message to the main agent",
		toSub: "Message to subagent {agent}",
		approve: "Send",
		reject: "Don't send",
		sending: "Sending…",
		sentTo: "Sent",
		rejected: "Not sent",
		deliverFailed: "Not delivered: {error}",
		pendingHint: "Not sent yet; it goes out when you approve",
		tooLong: "At most {n} characters",
	},
});

type T = (key: keyof typeof M.zh, vars?: Record<string, string | number>) => string;

export function AskPanel() {
	const t = useT(M);
	const sessionId = useStore((s) => s.session?.id ?? null);
	const state = useAsk((s) => (s.sessionId === sessionId ? s.state : null));
	const undo = useAsk((s) => (s.sessionId === sessionId ? s.undo : null));
	// Re-render when the conversation moves on, so the "new messages" hint stays current.
	useStore((s) => s.session?.messages.length);
	const scroller = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (sessionId) void loadAsk(sessionId);
	}, [sessionId]);

	const turns = state?.turns ?? [];
	const busy = turns.some((x) => x.pending);
	const last = turns.at(-1);
	const fresh = last && !busy ? newMessagesSince(last.basedOn) : 0;

	useLayoutEffect(() => {
		const el = scroller.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [turns.length, last?.answer.length, undo]);

	if (!sessionId) return null;
	const noModel = state !== null && !state.effectiveModel;

	return (
		<div className="flex h-full flex-col">
			<header className="shrink-0 border-b hairline px-4 pb-2.5 pt-3">
				<div className="flex items-center gap-2">
					{state?.effectiveModel && <ModelChip t={t} />}
					<ThinkingChip t={t} />
					<span className="flex-1" />
					<button
						type="button"
						onClick={() => void clearAsk()}
						disabled={!turns.length}
						className="grid size-7 place-items-center rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-40 disabled:hover:bg-transparent"
						title={t("clear")}
						aria-label={t("clear")}
					>
						<Trash2 className="size-4" />
					</button>
				</div>
				<p className="mt-0.5 flex items-center gap-1.5 text-xs text-ink-500">
					<Lock className="size-3 shrink-0" />
					{state?.watch?.status === "active" ? t("scopeWatch") : t("scope")}
				</p>
			</header>

			<AskWatchPanel key={sessionId} watch={state?.watch} disabled={state === null || noModel} />

			<div ref={scroller} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3.5">
				{noModel ? (
					<div className="space-y-2 text-sm text-ink-300">
						<p>{t("noModel")}</p>
						<button type="button" onClick={() => openSettings("gateways")} className="rounded-md bg-ink-800 px-2.5 py-1 text-ink-100 hover:bg-ink-700">
							{t("toGateways")}
						</button>
					</div>
				) : !turns.length ? (
					<Examples t={t} />
				) : (
					turns.map((turn) => <Turn key={turn.id} turn={turn} proposals={(state?.proposals ?? []).filter((p) => p.turnId === turn.id)} t={t} />)
				)}
				{fresh > 0 && (
					<p className="flex items-center gap-1.5 rounded-lg bg-ink-850 px-2.5 py-1.5 text-xs text-ink-300">
						<RefreshCw className="size-3.5 shrink-0" />
						{t("updated", { n: String(fresh) })}
					</p>
				)}
				{undo && (
					<div className="flex justify-center">
						<div className="flex items-center gap-3 rounded-full border hairline bg-ink-800 px-3 py-1.5 text-sm text-ink-100">
							{t("cleared", { n: String(undo.count) })}
							<button type="button" onClick={() => void undoClearAsk()} className="font-semibold hover:underline">
								{t("undo")}
							</button>
						</div>
					</div>
				)}
			</div>

			{state?.unsaved && <p className="shrink-0 px-4 pb-1 text-xs text-amber-400">{t("unsaved")}</p>}
			<AskInput t={t} busy={busy} disabled={noModel} empty={!turns.length} />
		</div>
	);
}

function Examples({ t }: { t: T }) {
	return (
		<div className="grid gap-2 text-sm">
			<span className="text-ink-500">{t("examples")}</span>
			{(["ex1", "ex2", "ex3"] as const).map((k) => (
				<button key={k} type="button" onClick={() => void sendAsk(t(k))} className="rounded-lg bg-ink-850 px-2.5 py-1.5 text-left text-ink-300 hover:bg-ink-800 hover:text-ink-100">
					{t(k)}
				</button>
			))}
		</div>
	);
}

function Turn({ turn, proposals, t }: { turn: AskTurn; proposals: AskProposal[]; t: T }) {
	const [copied, setCopied] = useState(false);
	const error = turn.error === "stopped" ? t("stopped") : turn.error === "timeout" ? t("timeout") : turn.error ? t("failed", { error: turn.error }) : null;
	const copy = async () => {
		await copyToClipboard(turn.answer);
		setCopied(true);
		setTimeout(() => setCopied(false), 1200);
	};
	const [relaying, setRelaying] = useState(false);
	const relay = async () => {
		setRelaying(true);
		try {
			await relayToMain(turn.id);
		} finally {
			setRelaying(false);
		}
	};
	return (
		<div className="space-y-2">
			<div className="ml-auto w-fit max-w-[88%] whitespace-pre-wrap break-words rounded-2xl bg-ink-800 px-3 py-1.5 text-base text-ink-100">{turn.question}</div>
			<div className="text-base text-ink-200">
				{turn.actions?.map((a, i) => (
					<ActionLine key={`${a.tool}-${i}`} action={a} t={t} />
				))}
				{turn.answer ? <Markdown text={turn.answer} /> : turn.pending ? <span className="text-sm text-ink-500">{t("answering")}</span> : null}
				{turn.pending && turn.answer && <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-ink-400 align-middle" />}
				{error && <p className="mt-1 text-xs text-rose-400">{error}</p>}
				{proposals.map((p) => (
					<ProposalCard key={p.id} proposal={p} t={t} />
				))}
				{!turn.pending && (
					<div className="mt-1 flex items-center gap-0.5 text-xs text-ink-500">
						{turn.answer && (
							<>
								<button type="button" onClick={() => void copy()} className="grid size-6 place-items-center rounded hover:bg-ink-800 hover:text-ink-100" title={copied ? t("copied") : t("copy")} aria-label={t("copy")}>
									{copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
								</button>
								<button type="button" onClick={() => void relay()} disabled={relaying} className="grid size-6 place-items-center rounded hover:bg-ink-800 hover:text-ink-100 disabled:opacity-50" title={relaying ? t("relaying") : t("relay")} aria-label={t("relay")}>
									<Send className="size-3.5" />
								</button>
							</>
						)}
						<span className="ml-auto">{t("basedOn", { n: String(turn.basedOnTurns) })}</span>
					</div>
				)}
			</div>
		</div>
	);
}

/** One line for something the agent looked at or drafted while answering. */
function ActionLine({ action, t }: { action: AskAction; t: T }) {
	const id = action.detail ?? "";
	const labels: Record<string, string> = {
		subagent_status: id ? t("actStatusOne", { id }) : t("actStatus"),
		ask_main: t("actAskMain"),
		ask_subagent: t("actAskSub", { id }),
		send_to_main: t("actMain"),
		send_to_subagent: t("actSub", { id }),
	};
	return <p className="mb-1 text-xs text-ink-500">{labels[action.tool] ?? action.tool}</p>;
}

/**
 * A message the agent drafted for another agent. Nothing has been sent: the user can edit the words, then send or drop it.
 * A draft that failed to go out stays here with the reason and can be sent again.
 */
function ProposalCard({ proposal, t }: { proposal: AskProposal; t: T }) {
	const [text, setText] = useState(proposal.text);
	const [busy, setBusy] = useState(false);
	const open = proposal.status === "pending" || proposal.status === "failed";
	const target = proposal.to.kind === "main" ? t("toMain") : t("toSub", { agent: proposal.to.agent ?? proposal.to.id });
	const body = text.trim();
	const tooLong = body.length > ASK_PROPOSAL_MAX_CHARS;
	const decide = async (action: "approve" | "reject") => {
		setBusy(true);
		try {
			await decideProposal(proposal.id, action, action === "approve" ? body : undefined);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="mt-2 rounded-xl border hairline bg-ink-850 px-3 py-2.5">
			<div className="flex items-center gap-1.5 text-xs text-ink-400">
				<Send className="size-3.5 shrink-0" />
				<span className="min-w-0 flex-1 truncate">{target}</span>
				{proposal.status === "sent" && <span className="text-emerald-400">{t("sentTo")}</span>}
				{proposal.status === "rejected" && <span>{t("rejected")}</span>}
			</div>
			{open ? (
				<>
					<textarea
						value={text}
						rows={Math.min(8, Math.max(2, text.split("\n").length))}
						onChange={(e) => setText(e.target.value)}
						disabled={busy}
						className="mt-1.5 w-full resize-none rounded-lg bg-ink-900 px-2 py-1.5 text-sm text-ink-100 outline-none focus:ring-1 focus:ring-ink-600"
					/>
					{proposal.status === "failed" ? <p className="mt-1 text-xs text-rose-400">{t("deliverFailed", { error: localizeError(proposal.error ?? "") })}</p> : <p className="mt-1 text-xs text-ink-500">{t("pendingHint")}</p>}
					{tooLong && <p className="mt-1 text-xs text-rose-400">{t("tooLong", { n: String(ASK_PROPOSAL_MAX_CHARS) })}</p>}
					<div className="mt-2 flex items-center justify-end gap-2">
						<button type="button" onClick={() => void decide("reject")} disabled={busy} className="rounded-md px-2.5 py-1 text-xs text-ink-300 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-50">
							{t("reject")}
						</button>
						<button type="button" onClick={() => void decide("approve")} disabled={busy || !body || tooLong} className="rounded-md bg-ember-500 px-2.5 py-1 text-xs font-medium text-white hover:bg-ember-400 disabled:opacity-50">
							{busy ? t("sending") : t("approve")}
						</button>
					</div>
				</>
			) : (
				<p className="mt-1.5 line-clamp-3 text-sm break-words whitespace-pre-wrap text-ink-400">{proposal.text}</p>
			)}
		</div>
	);
}

function ThinkingChip({ t }: { t: T }) {
	const state = useAsk((s) => s.state);
	const levels = state?.thinkingLevels;
	if (!levels?.some((l) => l !== "off") || !state?.effectiveThinking) return null;
	const selected = state.thinking && levels.includes(state.thinking) ? state.thinking : "";
	return (
		<select
			aria-label={t("effort")}
			title={t("effort")}
			value={selected}
			onChange={(e) => pickAskThinking(levels.find((l) => l === e.target.value) ?? null)}
			className="shrink-0 rounded-full border-0 bg-ink-800 py-0.5 pl-2 pr-6 text-xs text-ink-300 hover:text-ink-100"
		>
			<option value="">{t("thinking")} · {t("autoEffort")}{!selected && ` (${t(state.effectiveThinking)})`}</option>
			{levels.map((level) => <option key={level} value={level}>{t("thinking")} · {t(level)}</option>)}
		</select>
	);
}

/** The model of this panel: gateway models the host can call itself; changing it never touches the conversation's model. */
function ModelChip({ t }: { t: T }) {
	const chosen = useAsk((s) => s.state?.model);
	const effective = useAsk((s) => s.state?.effectiveModel);
	const [models, setModels] = useState<ModelInfo[]>([]);
	useEffect(() => {
		void call((c) => c.rpc("model.list", {})).then((list) => list && setModels(list));
	}, []);
	const key = (m: { provider: string; id: string }) => `${m.provider}/${m.id}`;
	const value = chosen ? key(chosen) : "";
	return (
		<select
			value={value}
			onChange={(e) => {
				const m = models.find((x) => key(x) === e.target.value);
				pickAskModel(m ? { provider: m.provider, id: m.id } : null);
			}}
			title={t("model")}
			aria-label={t("model")}
			className="min-w-0 max-w-44 truncate rounded-full border-0 bg-ink-800 py-0.5 pl-2 pr-6 text-xs text-ink-300 hover:text-ink-100"
		>
			<option value="">{`${t("defaultModel")}${!chosen && effective ? ` · ${effective.id}` : ""}`}</option>
			{models.map((m) => (
				<option key={key(m)} value={key(m)}>
					{m.name || m.id}
				</option>
			))}
		</select>
	);
}

function AskInput({ t, busy, disabled, empty }: { t: T; busy: boolean; disabled: boolean; empty: boolean }) {
	const pending = useAsk((s) => s.sessionId);
	const open = useStore((s) => s.session?.id ?? null);
	const [text, setTextState] = useState(() => (open ? askDrafts.get(open) : "") ?? "");
	const setText = (v: string) => {
		setTextState(v);
		if (open) v ? askDrafts.set(open, v) : askDrafts.delete(open);
	};
	const ref = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		ref.current?.focus();
	}, [pending]);

	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
	}, [text]);

	const submit = async () => {
		const q = text.trim();
		if (!q || busy || disabled) return;
		setText("");
		if (!(await sendAsk(q))) setText(q);
	};
	const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
			e.preventDefault();
			void submit();
		}
	};
	return (
		<div className="shrink-0 px-3 pb-3.5 pt-2">
			<div className="flex items-end gap-2 rounded-2xl border hairline bg-ink-850 py-2 pl-3 pr-2 focus-within:border-ink-600">
				<textarea
					ref={ref}
					rows={1}
					value={text}
					disabled={disabled}
					onChange={(e) => setText(e.target.value)}
					onKeyDown={onKey}
					placeholder={busy ? t("answering") : empty ? t("placeholderEmpty") : t("placeholder")}
					className="min-h-6 flex-1 resize-none bg-transparent text-base text-ink-100 outline-none placeholder:text-ink-500"
				/>
				{busy ? (
					<button type="button" onClick={stopAsk} className="grid size-7 shrink-0 place-items-center rounded-full bg-ink-100 text-ink-950 hover:opacity-85" title={t("stop")} aria-label={t("stop")}>
						<Square className="size-3 fill-current" />
					</button>
				) : (
					<button
						type="button"
						onClick={() => void submit()}
						disabled={!text.trim() || disabled}
						className={clsx("grid size-7 shrink-0 place-items-center rounded-full transition", text.trim() ? "bg-ember-500 text-white hover:bg-ember-400" : "bg-ink-800 text-ink-500")}
						title={t("send")}
						aria-label={t("send")}
					>
						<ArrowUp className="size-4" strokeWidth={2.5} />
					</button>
				)}
			</div>
		</div>
	);
}
