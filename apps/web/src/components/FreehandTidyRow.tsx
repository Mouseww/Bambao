import type { FreehandTidy } from "@bambao/protocol";
import clsx from "clsx";
import { ChevronDown, ChevronUp, CircleMinus, PencilLine, Scissors } from "lucide-react";
import { useState } from "react";
import { fmtChange, fmtItemK, fmtK, parseToolExcerpt, stripMarkdown } from "../lib/freehand.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { Collapse } from "./ui.tsx";

const M = defineMessages({
	zh: {
		tidied: "已整理上下文：{parts} · {from} → {to}（{change}）",
		tidiedBare: "已整理上下文 · {from} → {to}（{change}）",
		removed: "移出 {n} 条",
		rewritten: "改写 {n} 条",
		join: "、",
		view: "查看",
		hide: "收起",
	},
	en: {
		tidied: "Context tidied: {parts} · {from} → {to} ({change})",
		tidiedBare: "Context tidied · {from} → {to} ({change})",
		removed: "removed {n}",
		rewritten: "rewrote {n}",
		join: ", ",
		view: "View",
		hide: "Hide",
	},
});

/** Labels of removed tool results by the tool that made them. */
const L = defineMessages({
	zh: { bash: "{target} 输出", read: "读取 {target}", write: "写入 {target} 的回执", edit: "修改 {target} 的回执", search: "{target} 的结果" },
	en: { bash: "{target} output", read: "Read {target}", write: "Write receipt for {target}", edit: "Edit receipt for {target}", search: "Results of {target}" },
});

/** Section headings of the opened card. */
const H = defineMessages({
	zh: { removed: "移出 {n} 条", rewritten: "改写 {n} 条" },
	en: { removed: "Removed {n}", rewritten: "Rewritten {n}" },
});

export interface FreehandTidyRowProps {
	tidy: FreehandTidy;
}

/** A muted divider where the model tidied its context (mockup A1); "查看" opens what it took out and rewrote (A2). */
export function FreehandTidyRow({ tidy }: FreehandTidyRowProps) {
	const t = useT(M);
	const [open, setOpen] = useState(false);
	const removed = tidy.removed.length;
	const rewritten = tidy.rewritten.length;
	const parts = [removed > 0 ? t("removed", { n: removed }) : "", rewritten > 0 ? t("rewritten", { n: rewritten }) : ""].filter(Boolean).join(t("join"));
	const sizes = { from: fmtK(tidy.contextBefore), to: fmtK(tidy.contextAfter), change: fmtChange(tidy.contextBefore, tidy.contextAfter) };
	const label = parts ? t("tidied", { parts, ...sizes }) : t("tidiedBare", sizes);
	const listed = removed + rewritten > 0;
	return (
		<div>
			<div className="flex items-center gap-3 text-xs text-ink-500">
				<span className="h-px flex-1 bg-ink-800" />
				<span className="flex min-w-0 items-center gap-1.5">
					<Scissors className="size-3.5 shrink-0" />
					<span className="min-w-0 truncate">{label}</span>
				</span>
				{listed && (
					<button
						type="button"
						onClick={() => setOpen(!open)}
						aria-expanded={open}
						className={clsx("flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 transition-colors hover:bg-ink-800 hover:text-ink-200", open && "bg-ink-800 text-ink-300")}
					>
						{t(open ? "hide" : "view")}
						{open ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
					</button>
				)}
				<span className="h-px flex-1 bg-ink-800" />
			</div>
			{listed && (
				<Collapse open={open}>
					<TidyDetails tidy={tidy} />
				</Collapse>
			)}
		</div>
	);
}

function TidyDetails({ tidy }: FreehandTidyRowProps) {
	const t = useT(H);
	const label = useT(L);
	const nameOf = (excerpt: string): string => {
		const parsed = parseToolExcerpt(excerpt);
		return parsed ? label(parsed.kind, { target: parsed.target }) : excerpt;
	};
	return (
		<div className="mt-2 rounded-xl border hairline">
			{tidy.removed.length > 0 && (
				<section className="px-3.5 py-2.5">
					<div className="mb-1 flex items-center gap-1.5 text-xs text-ink-500">
						<CircleMinus className="size-3.5" /> {t("removed", { n: tidy.removed.length })}
					</div>
					<ul>
						{tidy.removed.map((r) => (
							<li key={`${r.ref.role}:${r.ref.timestamp}`} className="flex items-baseline gap-3 py-1.5 text-sm">
								<span className="min-w-0 flex-1 truncate text-ink-300">{nameOf(r.excerpt)}</span>
								<span className="shrink-0 font-mono text-xs text-ink-500">{fmtItemK(r.tokens)}</span>
							</li>
						))}
					</ul>
				</section>
			)}
			{tidy.rewritten.length > 0 && (
				<section className={clsx("px-3.5 py-2.5", tidy.removed.length > 0 && "border-t hairline")}>
					<div className="mb-1 flex items-center gap-1.5 text-xs text-ink-500">
						<PencilLine className="size-3.5" /> {t("rewritten", { n: tidy.rewritten.length })}
					</div>
					<ul>
						{tidy.rewritten.map((r) => (
							<li key={`${r.ref.role}:${r.ref.timestamp}`} className="py-1.5">
								<div className="flex items-baseline gap-3">
									<span className="min-w-0 flex-1 truncate text-xs text-ink-500 line-through">{stripMarkdown(r.before)}</span>
									<span className="shrink-0 font-mono text-xs text-ink-500">
										{fmtItemK(r.tokensBefore)} → {fmtItemK(r.tokensAfter)}
									</span>
								</div>
								<div className="mt-0.5 text-sm break-words text-ink-200">{r.after}</div>
							</li>
						))}
					</ul>
				</section>
			)}
		</div>
	);
}
