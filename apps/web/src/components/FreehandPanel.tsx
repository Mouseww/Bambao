import type { ContextMode } from "@bambao/protocol";
import { useEffect } from "react";
import { fmtK, fmtUsd, freehandOffered } from "../lib/freehand.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { refreshFreehand, setContextMode, useStore } from "../lib/store.ts";
import { useStoredFlag } from "../lib/useStoredFlag.ts";
import { CollapseRow } from "./CollapseRow.tsx";
import { useFreehandReport } from "./FreehandContext.tsx";
import { InfoBubble, InfoTip, useInfoTip } from "./InfoTip.tsx";
import { FreehandSparkline } from "./FreehandSparkline.tsx";
import { OnlyBadge } from "./ParityBadge.tsx";
import { Segmented } from "./SettingsView.tsx";

const M = defineMessages({
	zh: {
		title: "FreeHand",
		mode: "上下文模式",
		auto: "自动压缩",
		freehand: "FreeHand",
		size: "上下文大小",
		turn: "第 {n} 轮",
		tidied: "整理",
		savedTokens: "累计省下输入",
		tokens: "{n} tokens",
		savedUsd: "约省",
		note: "按不整理时后续每轮都要多带这些内容估算",
		status: "模型看到的状态",
		sumContext: "上下文 {n}",
		sumSaved: "省下 {n} tokens",
		sumUsd: "（约 {v}）",
	},
	en: {
		title: "FreeHand",
		mode: "Context mode",
		auto: "Auto-compact",
		freehand: "FreeHand",
		size: "Context size",
		turn: "Call {n}",
		tidied: "Tidied",
		savedTokens: "Input saved so far",
		tokens: "{n} tokens",
		savedUsd: "About",
		note: "Estimated as what every later call would have carried without the tidies",
		status: "What the model sees",
		sumContext: "Context {n}",
		sumSaved: "saved {n} tokens",
		sumUsd: " (about {v})",
	},
});

const DETAILS_OPEN_KEY = "bambao.ui.freehandDetailsOpen";
const DETAILS_ID = "freehand-details";
const TIP_ID = "freehand-tip";

/**
 * Bottom of the context popover (mockup C): switch the open chat between auto-compaction and FreeHand, and see what
 * FreeHand has done. Only for PI chats whose agent offers FreeHand; in auto mode with no history it is just the switch.
 */
export function FreehandPanel() {
	const t = useT(M);
	const id = useStore((s) => s.session?.id);
	const offered = useStore((s) => freehandOffered(s.session?.runtime, s.session?.capabilities.contextModes));
	const mode = useStore((s) => s.session?.contextMode ?? "auto");
	const report = useFreehandReport();
	const [open, toggle] = useStoredFlag(DETAILS_OPEN_KEY, false);
	const tip = useInfoTip();
	// Mounted when the popover opens: fetch then, so the series and savings include turns since the last tidy event.
	useEffect(() => {
		if (id && offered) void refreshFreehand(id);
	}, [id, offered]);
	if (!id || !offered) return null;

	const pick = (next: ContextMode) => {
		if (next === mode) return;
		void setContextMode(next).then(() => {
			if (next === "freehand") void refreshFreehand(id);
		});
	};
	const series = report?.series ?? [];
	const first = series[0];
	const last = series[series.length - 1];

	return (
		<div className="mt-3 border-t hairline pt-2.5">
			<div ref={tip.ref}>
				<div className="flex items-center gap-1.5 text-xs font-medium text-ink-200">
					{t("title")}
					{report && <InfoTip label={t("title")} open={tip.open} onToggle={tip.toggle} bubbleId={TIP_ID} />}
				</div>
				{report && (
					<InfoBubble id={TIP_ID} open={tip.open}>
						<p>{t("note")}</p>
						{report.statusLine && (
							<div className="mt-2">
								<div className="text-xs font-medium text-ink-200">{t("status")}</div>
								<p className="mt-1 font-mono text-xs break-words text-ink-500">{report.statusLine}</p>
							</div>
						)}
					</InfoBubble>
				)}
			</div>
			<div className="mt-2 flex items-center gap-3">
				<span className="flex shrink-0 items-center gap-1.5 text-xs text-ink-500">
					{t("mode")}
					<OnlyBadge feature="contextMode" />
				</span>
				<div className="flex min-w-0 flex-1 justify-end">
					<Segmented<ContextMode>
						value={mode}
						onChange={pick}
						options={[
							{ value: "auto", label: t("auto") },
							{ value: "freehand", label: t("freehand") },
						]}
					/>
				</div>
			</div>
			{report && (
				<CollapseRow className="mt-2.5" open={open} onToggle={toggle} controls={DETAILS_ID}>
					{summaryLine(t, last?.tokens, report.savedTokens, report.savedUsd)}
				</CollapseRow>
			)}
			{report && open && (
				<div id={DETAILS_ID}>
					{first && last && (
						<div className="mt-3">
							<div className="flex items-baseline justify-between text-xs">
								<span className="text-ink-300">{t("size")}</span>
								<span className="font-mono text-ink-300">{fmtK(last.tokens)}</span>
							</div>
							<div className="mt-1.5">
								<FreehandSparkline series={series} tidiedLabel={t("tidied")} />
							</div>
							<div className="mt-1 flex justify-between text-xs text-ink-600">
								<span>{t("turn", { n: first.turn })}</span>
								<span>{t("turn", { n: last.turn })}</span>
							</div>
						</div>
					)}
					<div className="mt-3 grid grid-cols-2 gap-2">
						<SavedCard label={t("savedTokens")} value={t("tokens", { n: fmtK(report.savedTokens) })} />
						{report.savedUsd !== undefined && <SavedCard label={t("savedUsd")} value={fmtUsd(report.savedUsd)} />}
					</div>
				</div>
			)}
		</div>
	);
}

type Translate = (key: "sumContext" | "sumSaved" | "sumUsd", vars?: Record<string, string | number>) => string;

/** "Context 48k · saved 1.2M tokens (about $3.60)": the context part needs a series, the dollar part a price. */
function summaryLine(t: Translate, contextTokens: number | undefined, savedTokens: number, savedUsd: number | undefined): string {
	const parts: string[] = [];
	if (contextTokens !== undefined) parts.push(t("sumContext", { n: fmtK(contextTokens) }));
	const usd = savedUsd !== undefined ? t("sumUsd", { v: fmtUsd(savedUsd) }) : "";
	parts.push(`${t("sumSaved", { n: fmtK(savedTokens) })}${usd}`);
	return parts.join(" · ");
}

function SavedCard({ label, value }: { label: string; value: string }) {
	return (
		<div className="rounded-lg border hairline px-2.5 py-2">
			<div className="text-xs text-ink-500">{label}</div>
			<div className="mt-0.5 font-mono text-sm text-ink-100">{value}</div>
		</div>
	);
}
