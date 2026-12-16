import clsx from "clsx";
import { Minimize2 } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ContextBreakdown } from "@bambao/protocol";
import { cacheRate, fmtPercent, fmtTokens } from "../lib/format.ts";
import { speedTracker } from "../lib/speed.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { call, refreshStats, toast, useSessionPick, useStore } from "../lib/store.ts";
import { Button } from "./ui.tsx";
import { EstimateBadge } from "./ParityBadge.tsx";
import { FreehandPanel } from "./FreehandPanel.tsx";
import { contextIsEstimate, noCompactReason } from "../lib/parity.ts";
import { usePopover } from "./TitleBar.tsx";
import { CollapseRow } from "./CollapseRow.tsx";
import { InfoBubble, InfoTip, useInfoTip } from "./InfoTip.tsx";
import { useSpaceAbove } from "../lib/useSpaceAbove.ts";
import { useStoredFlag } from "../lib/useStoredFlag.ts";

const M = defineMessages({
	zh: {
		title: "上下文用量",
		system: "系统提示词",
		tools: "工具定义",
		user: "用户消息",
		assistant: "助手回复",
		toolResults: "工具结果",
		other: "其他",
		unattributed: "未归因",
		free: "剩余空间",
		estimate: "助手回复按模型上报的输出量计（含推理）。其余各项中，中日韩文字按 1 字 ≈ 1 token，英文和代码先按 4 字符 ≈ 1 token 估算，再按模型上报的总量校准英文和代码部分。校准幅度超出范围时，差额计入「未归因」",
		unknown: "模型未返回用量（或刚压缩完），以下均为本地估算值",
		compact: "压缩上下文",
		compacting: "开始压缩上下文…",
		busy: "对话进行中，无法压缩",
		noCompact: "当前 Agent 不支持手动压缩",
		noCompactUntilUsage: "当前 Agent 此时不支持手动压缩",
		io: "累计输入 {i} · 输出 {o}",
		cacheHit: "缓存命中率 {r}（读取 {c} / 写入 {w}）",
		speed: "生成速度",
		speedNow: "当前 {v} tokens/s（估算）",
		speedShort: "{v} tokens/s",
		speedLast: "上一条回复 {v} tokens/s · 输出 {n} tokens",
		speedAvg: "本次打开以来平均 {v} tokens/s（{n} 条回复）",
		speedTtft: "首字延迟 {v}",
		speedNone: "还没有可统计的回复（需要流式输出）",
		speedNote: "从第一个字出来开始计时，不含等待首字的时间；输出 token 数以模型上报为准，进行中的速度为估算。",
	},
	en: {
		title: "Context usage",
		system: "System prompt",
		tools: "Tool definitions",
		user: "User messages",
		assistant: "Assistant replies",
		toolResults: "Tool results",
		other: "Other",
		unattributed: "Unattributed",
		free: "Free space",
		estimate: "Replies count the output the model reported (reasoning included). In the other parts CJK text counts about 1 token per character; English and code start at ~4 characters per token and are then fitted to the model-reported total. When that correction is out of range, the gap shows as \"Unattributed\"",
		unknown: "The model reported no usage (or the chat was just compacted); all figures are local estimates",
		compact: "Compact context",
		compacting: "Compacting context…",
		busy: "Cannot compact while a run is in progress",
		noCompact: "This agent cannot compact on request",
		noCompactUntilUsage: "This agent cannot compact on request right now",
		io: "Total input {i} · output {o}",
		cacheHit: "Cache hit rate {r} (read {c} / write {w})",
		speed: "Generation speed",
		speedNow: "Now {v} tokens/s (estimated)",
		speedShort: "{v} tokens/s",
		speedLast: "Last reply {v} tokens/s · {n} tokens out",
		speedAvg: "Average since opening {v} tokens/s ({n} replies)",
		speedTtft: "Time to first token {v}",
		speedNone: "No timed reply yet (needs streaming output)",
		speedNote: "Timed from the first token, so the wait for it is not included. Token counts come from the model; the live figure is an estimate.",
	},
});

const PARTS: { key: keyof ContextBreakdown | "unattributed"; color: string }[] = [
	{ key: "system", color: "bg-sky-400" },
	{ key: "tools", color: "bg-moss-400" },
	{ key: "user", color: "bg-ember-300" },
	{ key: "assistant", color: "bg-ember-500" },
	{ key: "toolResults", color: "bg-rose-400" },
	{ key: "other", color: "bg-ink-400" },
	{ key: "unattributed", color: "bg-ink-600" },
];

const fmt = fmtTokens;

const SPEED_OPEN_KEY = "bambao.ui.ctxSpeedOpen";
const SPEED_REGION_ID = "context-speed-details";
const TITLE_TIP_ID = "context-title-tip";
const SPEED_TIP_ID = "context-speed-tip";

/** Speed of the open conversation; re-reads twice a second while a reply is being written so the live figure moves. */
function useSpeed() {
	const id = useStore((s) => s.session?.id);
	const streaming = useStore((s) => s.session?.isStreaming ?? false);
	const summary = useSyncExternalStore(speedTracker.subscribe, () => speedTracker.summary(id ?? ""));
	const [, tick] = useState(0);
	useEffect(() => {
		if (!streaming) return;
		const iv = setInterval(() => tick((n) => n + 1), 500);
		return () => clearInterval(iv);
	}, [streaming]);
	return { summary, live: id && streaming ? speedTracker.live(id, Date.now()) : null };
}

const fmtRate = (v: number) => (v >= 100 ? String(Math.round(v)) : v.toFixed(1));
const fmtMs = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/** Any use at all shows as at least this much of the ring, so a young chat does not look empty. */
const MIN_ARC = 4;

function Ring({ percent }: { percent: number | null }) {
	const p = Math.min(Math.max(percent ?? 0, 0), 100);
	const r = 8;
	const c = 2 * Math.PI * r;
	const color = p > 85 ? "var(--color-rose-400)" : p > 60 ? "var(--color-ember-300)" : "var(--color-moss-400)";
	return (
		<svg viewBox="0 0 20 20" className="size-4 -rotate-90">
			<circle cx="10" cy="10" r={r} fill="none" stroke="var(--color-ink-700)" strokeWidth="2.5" />
			{p > 0 && <circle cx="10" cy="10" r={r} fill="none" stroke={color} strokeWidth="2.5" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(p, MIN_ARC) / 100)} strokeLinecap="round" />}
		</svg>
	);
}

const METER_FIELDS = ["id", "stats", "banner", "isStreaming", "runtime", "capabilities"] as const;

/** One line of the same numbers as the ring, for the phone's model sheet (the ring itself is not in the phone's row). */
export function ContextLine() {
	const t = useT(M);
	const stats = useSessionPick(METER_FIELDS)?.stats;
	if (!stats || !(stats.contextTokens > 0)) return null;
	const percent = stats.contextPercent != null ? ` · ${Math.round(stats.contextPercent)}%` : "";
	return (
		<div className="flex items-center gap-2 border-t hairline px-4 py-2 text-xs text-ink-400">
			<Ring percent={stats.contextPercent} />
			<span>{t("title")}</span>
			<span className="ml-auto font-mono text-ink-300">
				{stats.contextEstimated ? "~" : ""}
				{fmt(stats.contextTokens)} / {fmt(stats.contextWindow)}
				{percent}
			</span>
		</div>
	);
}

/** Composer-footer usage ring; opens a popover with the context makeup and a manual compact action. */
export function ContextMeter() {
	const t = useT(M);
	// Stats and banner change at the end of a turn, not with every streamed frame.
	const session = useSessionPick(METER_FIELDS);
	const { open, setOpen, ref } = usePopover();
	const maxHeight = useSpaceAbove(open, ref);
	const [speedOpen, toggleSpeed] = useStoredFlag(SPEED_OPEN_KEY, false);
	const [starting, setStarting] = useState(false);
	const titleTip = useInfoTip();
	const speedTip = useInfoTip();
	const { summary, live } = useSpeed();
	const stats = session?.stats;
	// Nothing used yet (a new chat, or an empty one): the ring stays, empty, so its place in the row never changes.
	if (!session || !stats || !(stats.contextTokens > 0)) {
		return (
			<div className="shrink-0">
				<span className="flex items-center rounded-lg px-2 py-1" title={t("title")} role="img" aria-label={t("title")}>
					<Ring percent={0} />
				</span>
			</div>
		);
	}

	const window_ = stats.contextWindow;
	const used = stats.contextTokens;
	const parts = PARTS.map((p) => ({ ...p, tokens: p.key === "unattributed" ? 0 : (stats.breakdown?.[p.key] ?? 0) }));
	const sum = parts.reduce((a, p) => a + p.tokens, 0);
	const gap = stats.contextEstimated ? 0 : Math.max(used - sum, 0);
	const shown = parts.map((p) => (p.key === "unattributed" ? { ...p, tokens: gap } : p)).filter((p) => p.tokens > 0);
	const total = used;
	const compacting = starting || session.banner?.kind === "compaction";
	const noCompact = session.capabilities.compaction === "none";
	const compactWhy = noCompact ? t(noCompactReason(session.runtime)) : session.isStreaming ? t("busy") : compacting ? t("compacting") : undefined;
	const width = (tokens: number) => (window_ > 0 ? Math.min(100, (tokens / window_) * 100) : 0);

	const compact = async () => {
		if (starting || session.banner?.kind === "compaction") return;
		setStarting(true);
		const ok = await call((c) => c.rpc("chat.compact", { sessionId: session.id })).finally(() => setStarting(false));
		if (ok === undefined) return;
		toast(t("compacting"));
		setOpen(false);
		void refreshStats();
	};

	return (
		<div ref={ref} className="shrink-0 md:relative">
			<button
				type="button"
				onClick={() => {
					if (!open) void refreshStats();
					setOpen(!open);
				}}
				className="flex items-center gap-1.5 rounded-lg px-2 py-1 font-mono text-xs text-ink-400 transition-colors hover:bg-ink-800 hover:text-ink-100"
				title={`${t("title")} · ${stats.contextEstimated ? "~" : ""}${fmt(used)} / ${fmt(window_)}${stats.contextPercent != null ? ` · ${Math.round(stats.contextPercent)}%` : ""}`}
				aria-label={t("title")}
			>
				<Ring percent={stats.contextPercent} />
			</button>
			{open && (
				<div
					className="absolute right-3 left-3 bottom-full z-40 mb-2 md:left-auto md:right-0 md:w-80 animate-rise overflow-y-auto overscroll-contain rounded-xl border border-ink-700 bg-pop p-3.5 sheen"
					style={maxHeight !== undefined ? { maxHeight } : undefined}
				>
					<div ref={titleTip.ref}>
						<div className="flex items-baseline justify-between">
							<span className="flex items-center gap-2 text-sm font-medium text-ink-100">
								{t("title")}
								<InfoTip label={t("title")} open={titleTip.open} onToggle={titleTip.toggle} bubbleId={TITLE_TIP_ID} />
								{contextIsEstimate(session.runtime, stats.contextEstimated) && <EstimateBadge />}
							</span>
							<span className="font-mono text-xs text-ink-300">{stats.contextPercent != null ? `${stats.contextPercent.toFixed(1)}%` : "—"}</span>
						</div>
						<InfoBubble id={TITLE_TIP_ID} open={titleTip.open}>
							{stats.contextEstimated ? t("unknown") : t("estimate")}
						</InfoBubble>
					</div>

					<div className="mt-3 flex h-2 overflow-hidden rounded-full bg-ink-800">
						{shown.map((p) => (
							<div key={p.key} className={p.color} style={{ width: `${width(p.tokens)}%` }} title={`${t(p.key)} · ${fmt(p.tokens)}`} />
						))}
					</div>

					<ul className="mt-3 space-y-1.5 text-xs">
						{shown.map((p) => (
							<li key={p.key} className="flex items-center gap-2">
								<span className={clsx("size-2 shrink-0 rounded-full", p.color)} />
								<span className="flex-1 text-ink-300">{t(p.key)}</span>
								<span className="font-mono text-ink-400">{fmt(p.tokens)}</span>
							</li>
						))}
						<li className="flex items-center gap-2">
							<span className="size-2 shrink-0 rounded-full border border-ink-600" />
							<span className="flex-1 text-ink-300">{t("free")}</span>
							<span className="font-mono text-ink-400">{fmt(Math.max(window_ - total, 0))}</span>
						</li>
					</ul>

					<div ref={speedTip.ref} className="mt-3 border-t hairline pt-2.5">
						<CollapseRow
							open={speedOpen}
							onToggle={toggleSpeed}
							controls={SPEED_REGION_ID}
							hint={live?.tps != null ? t("speedShort", { v: fmtRate(live.tps) }) : undefined}
							titleAddon={<InfoTip label={t("speed")} open={speedTip.open} onToggle={speedTip.toggle} bubbleId={SPEED_TIP_ID} />}
						>
							<span className="font-medium text-ink-200">{t("speed")}</span>
						</CollapseRow>
						<InfoBubble id={SPEED_TIP_ID} open={speedTip.open}>
							{t("speedNote")}
						</InfoBubble>
						{speedOpen && (
							<div id={SPEED_REGION_ID}>
								<ul className="mt-1.5 space-y-1 font-mono text-xs text-ink-400">
									{live?.tps != null && <li className="text-ember-300">{t("speedNow", { v: fmtRate(live.tps) })}</li>}
									{summary.last ? (
										<>
											<li>{t("speedLast", { v: fmtRate(summary.last.tps), n: fmt(summary.last.outputTokens) })}</li>
											<li>{t("speedTtft", { v: fmtMs(summary.last.ttftMs) })}</li>
											{summary.avgTps != null && summary.replies > 1 && <li>{t("speedAvg", { v: fmtRate(summary.avgTps), n: summary.replies })}</li>}
										</>
									) : (
										!live?.tps && <li className="text-ink-500">{t("speedNone")}</li>
									)}
								</ul>
							</div>
						)}
					</div>

					<p className="mt-3 font-mono text-xs text-ink-500">
						{t("io", { i: fmt(stats.inputTokens), o: fmt(stats.outputTokens) })}
						{stats.totalCost > 0 && ` · $${stats.totalCost.toFixed(4)}`}
					</p>
					<p className="mt-1 font-mono text-xs text-ink-500">
						{t("cacheHit", {
							r: fmtPercent(cacheRate({ input: stats.inputTokens, cacheRead: stats.cacheReadTokens, cacheWrite: stats.cacheWriteTokens })),
							c: fmt(stats.cacheReadTokens),
							w: fmt(stats.cacheWriteTokens),
						})}
					</p>

					<Button variant="outline" className="mt-3 w-full" disabled={noCompact || session.isStreaming || compacting} title={compactWhy} onClick={() => void compact()}>
						<Minimize2 className="size-4" /> {t("compact")}
					</Button>
					<FreehandPanel />
				</div>
			)}
		</div>
	);
}
