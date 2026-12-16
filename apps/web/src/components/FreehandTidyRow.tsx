import type { FreehandTidy } from "@bambao/protocol";
import clsx from "clsx";
import { ChevronDown, ChevronUp, Scissors } from "lucide-react";
import { useState } from "react";
import { fmtChange, fmtK } from "../lib/freehand.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { FreehandTidyDetails } from "./FreehandTidyDetails.tsx";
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
					<FreehandTidyDetails tidy={tidy} />
				</Collapse>
			)}
		</div>
	);
}
