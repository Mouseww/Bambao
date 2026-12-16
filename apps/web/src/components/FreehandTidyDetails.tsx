import type { FreehandRemoved, FreehandRewritten, FreehandTidy } from "@bambao/protocol";
import clsx from "clsx";
import { ChevronDown, ChevronUp, CircleMinus, PencilLine } from "lucide-react";
import { type ReactNode, useState } from "react";
import { byFreed, fmtItemK, parseToolExcerpt, refKey, shownItems, stripMarkdown } from "../lib/freehand.ts";
import { defineMessages, useT } from "../lib/i18n.ts";

/** Section headings and the "show the rest" button. */
const H = defineMessages({
	zh: { removed: "移出 {n} 条", rewritten: "改写 {n} 条", more: "其余 {n} 条" },
	en: { removed: "Removed {n}", rewritten: "Rewritten {n}", more: "{n} more" },
});

/** Labels of removed tool results by the tool that made them. */
const L = defineMessages({
	zh: { bash: "{target} 输出", read: "读取 {target}", write: "写入 {target} 的回执", edit: "修改 {target} 的回执", search: "{target} 的结果" },
	en: { bash: "{target} output", read: "Read {target}", write: "Write receipt for {target}", edit: "Edit receipt for {target}", search: "Results of {target}" },
});

export interface FreehandTidyDetailsProps {
	tidy: FreehandTidy;
}

/**
 * What one tidy took out and rewrote (docs/mockups/freehand-tidy-compact-1.png): one line per item, largest
 * saving first, five per section until "N more"; a rewrite opens in place to show its original (compact-2).
 */
export function FreehandTidyDetails({ tidy }: FreehandTidyDetailsProps) {
	const hasRemoved = tidy.removed.length > 0;
	return (
		<div className="mt-2 rounded-xl border hairline">
			{hasRemoved && <RemovedSection items={tidy.removed} />}
			{tidy.rewritten.length > 0 && <RewrittenSection items={tidy.rewritten} divided={hasRemoved} />}
		</div>
	);
}

function RemovedSection({ items }: { items: readonly FreehandRemoved[] }) {
	const t = useT(H);
	const label = useT(L);
	const nameOf = (excerpt: string): string => {
		const parsed = parseToolExcerpt(excerpt);
		return parsed ? label(parsed.kind, { target: parsed.target }) : excerpt;
	};
	return (
		<Section icon={<CircleMinus className="size-3.5" />} title={t("removed", { n: items.length })} items={byFreed(items, (r) => r.tokens)}>
			{(r) => (
				<li key={refKey(r.ref)} className="flex items-baseline gap-3 py-1.5 text-sm">
					<span className="min-w-0 flex-1 truncate text-ink-300">{nameOf(r.excerpt)}</span>
					<span className="shrink-0 font-mono text-xs text-ink-500">{fmtItemK(r.tokens)}</span>
				</li>
			)}
		</Section>
	);
}

function RewrittenSection({ items, divided }: { items: readonly FreehandRewritten[]; divided: boolean }) {
	const t = useT(H);
	const [open, setOpen] = useState<string | null>(null);
	return (
		<Section
			icon={<PencilLine className="size-3.5" />}
			title={t("rewritten", { n: items.length })}
			items={byFreed(items, (r) => r.tokensBefore - r.tokensAfter)}
			divided={divided}
		>
			{(r) => {
				const key = refKey(r.ref);
				return <RewriteRow key={key} item={r} open={open === key} onToggle={() => setOpen(open === key ? null : key)} />;
			}}
		</Section>
	);
}

interface RewriteRowProps {
	item: FreehandRewritten;
	open: boolean;
	onToggle: () => void;
}

/** Closed: the new text on one line. Open: the struck-through original over the full new text. */
function RewriteRow({ item, open, onToggle }: RewriteRowProps) {
	const Chevron = open ? ChevronUp : ChevronDown;
	return (
		<li>
			<button
				type="button"
				onClick={onToggle}
				aria-expanded={open}
				className={clsx("-mx-2 block w-[calc(100%+1rem)] rounded-md px-2 py-1.5 text-left transition-colors hover:bg-ink-800/50", open && "bg-ink-800/50")}
			>
				<span className="flex items-baseline gap-3">
					{open ? (
						<span className="line-clamp-3 min-w-0 flex-1 text-xs break-words text-ink-500 line-through">{stripMarkdown(item.before)}</span>
					) : (
						<span className="min-w-0 flex-1 truncate text-sm text-ink-300">{item.after}</span>
					)}
					<span className="shrink-0 font-mono text-xs text-ink-500">
						{fmtItemK(item.tokensBefore)} → {fmtItemK(item.tokensAfter)}
					</span>
					<Chevron className={clsx("size-3.5 shrink-0 self-center", open ? "text-ink-400" : "text-ink-600")} />
				</span>
				{open && <span className="mt-1 block pr-6 text-sm break-words text-ink-200">{item.after}</span>}
			</button>
		</li>
	);
}

interface SectionProps<T> {
	icon: ReactNode;
	title: string;
	items: readonly T[];
	divided?: boolean;
	children: (item: T) => ReactNode;
}

/** A titled list that shows the first few items and a "N more" button for the rest. */
function Section<T>({ icon, title, items, divided = false, children }: SectionProps<T>) {
	const t = useT(H);
	const [all, setAll] = useState(false);
	const { shown, hidden } = shownItems(items, all);
	return (
		<section className={clsx("px-3.5 py-2.5", divided && "border-t hairline")}>
			<div className="mb-1 flex items-center gap-1.5 text-xs text-ink-500">
				{icon} {title}
			</div>
			<ul>{shown.map(children)}</ul>
			{hidden > 0 && (
				<button type="button" onClick={() => setAll(true)} className="mt-1 flex items-center gap-1 rounded-md py-0.5 text-xs text-ink-500 transition-colors hover:text-ink-200">
					{t("more", { n: hidden })}
					<ChevronDown className="size-3" />
				</button>
			)}
		</section>
	);
}
