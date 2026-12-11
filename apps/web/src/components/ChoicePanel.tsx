// The question the agent asked with the ask_user tool: a panel under the conversation while it waits, then a one-row
// record in the turn once it is answered. Several questions are paged, one per page, with tabs showing which are done.
import clsx from "clsx";
import { Check, Pencil } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { type ChoiceOutcome, type ChoicePending, type ChoiceQuestion, parseChoiceQuestions } from "@bambao/protocol";
import { submitChoice } from "../lib/choice.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { toast, useStore } from "../lib/store.ts";

const M = defineMessages({
	zh: {
		waiting: "Agent 在等你选择",
		other: "其他",
		otherHint: "自己填写",
		otherPlaceholder: "写下你的回答",
		hintSingle: "按数字键选择，Enter 提交；也可以直接在下方输入框回复",
		hintPaged: "选好后自动翻到下一题 · 数字键选择，← → 翻页",
		hintLast: "最后一题 · Enter 提交全部回答",
		prev: "上一题",
		next: "下一题",
		submit: "提交",
		submitAll: "提交 {n} 个回答",
		missing: "还有 {n} 题未选",
		gone: "这个问题已经结束了，回答没有送出",
		failed: "回答没有送出，请重试",
		answered: "已回答 {n} 个问题",
		replied: "没有选选项，直接回复了",
		cancelled: "问题已取消，没有回答",
		unattended: "无人值守运行，Agent 自行决定",
		otherPrefix: "其他：",
	},
	en: {
		waiting: "The agent is waiting for your choice",
		other: "Other",
		otherHint: "Write your own",
		otherPlaceholder: "Type your answer",
		hintSingle: "Press a number to pick, Enter to submit; or just reply in the box below",
		hintPaged: "Picking moves to the next question · numbers pick, ← → page",
		hintLast: "Last question · Enter submits all answers",
		prev: "Previous",
		next: "Next",
		submit: "Submit",
		submitAll: "Submit {n} answers",
		missing: "{n} left to answer",
		gone: "This question has ended; the answer was not sent",
		failed: "The answer was not sent, please try again",
		answered: "Answered {n} questions",
		replied: "Replied without picking an option",
		cancelled: "Question cancelled, not answered",
		unattended: "Unattended run, the agent decided on its own",
		otherPrefix: "Other: ",
	},
});

type Pick = { kind: "option"; index: number } | { kind: "other"; text: string };

const ADVANCE_MS = 180;

const answered = (p: Pick | undefined): boolean => p !== undefined && (p.kind === "option" || p.text.trim() !== "");

/** Mount with `key={pending.id}` so a new question starts clean. */
export function ChoicePanel({ pending }: { pending: ChoicePending }) {
	const t = useT(M);
	const client = useStore((s) => s.client);
	const questions = pending.questions;
	const paged = questions.length > 1;
	const [page, setPage] = useState(0);
	const [picks, setPicks] = useState<(Pick | undefined)[]>(() => questions.map(() => undefined));
	const [busy, setBusy] = useState(false);
	const otherRef = useRef<HTMLInputElement>(null);
	const advance = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(advance.current), []);

	const question = questions[page];
	const pick = picks[page];
	const last = page === questions.length - 1;
	const left = picks.filter((p) => !answered(p)).length;

	const setPick = (value: Pick) => setPicks((all) => all.map((p, i) => (i === page ? value : p)));
	const go = (to: number) => {
		clearTimeout(advance.current);
		setPage(Math.max(0, Math.min(questions.length - 1, to)));
	};

	const submit = async () => {
		if (busy || left > 0) return;
		const answers = picks.map((p, i) =>
			p?.kind === "other" ? { answer: p.text.trim(), other: true } : { answer: questions[i]?.options[p?.kind === "option" ? p.index : 0]?.label ?? "", other: false },
		);
		setBusy(true);
		try {
			if (!(await submitChoice(client, pending.id, { answers }))) toast(t("gone"), "warning");
		} catch {
			toast(t("failed"), "error");
		} finally {
			setBusy(false);
		}
	};

	const chooseOption = (index: number) => {
		setPick({ kind: "option", index });
		if (paged && !last) {
			clearTimeout(advance.current);
			advance.current = setTimeout(() => setPage((p) => Math.min(questions.length - 1, p + 1)), ADVANCE_MS);
		}
	};
	const chooseOther = () => {
		if (pick?.kind !== "other") setPick({ kind: "other", text: "" });
		requestAnimationFrame(() => otherRef.current?.focus());
	};
	const forward = () => (last || !paged ? void submit() : go(page + 1));

	const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
		if (!question || e.altKey || e.ctrlKey || e.metaKey) return;
		const typing = e.target instanceof HTMLInputElement;
		if (e.key === "Enter") {
			if (typing && !answered(pick)) return;
			e.preventDefault();
			forward();
			return;
		}
		if (typing) return;
		const n = Number(e.key);
		if (Number.isInteger(n) && n >= 1 && n <= question.options.length + 1) {
			e.preventDefault();
			if (n <= question.options.length) chooseOption(n - 1);
			else chooseOther();
		} else if (paged && e.key === "ArrowLeft") go(page - 1);
		else if (paged && e.key === "ArrowRight") go(page + 1);
	};

	if (!question) return null;
	const hint = !paged ? t("hintSingle") : last ? t("hintLast") : t("hintPaged");
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: keyboard shortcuts for the whole panel
		<div role="group" aria-label={t("waiting")} tabIndex={-1} onKeyDown={onKey} className="choice-panel rounded-xl border border-ink-700 bg-pop p-4 outline-none">
			<div className="mb-3 flex items-center gap-1.5 text-xs text-ink-500">
				<span className="size-1.5 rounded-full bg-ember-500" />
				{t("waiting")}
			</div>
			{paged && (
				<div className="mb-3 flex flex-wrap items-center gap-1.5">
					{questions.map((q, i) => {
						const current = i === page;
						const done = answered(picks[i]);
						return (
							<button
								key={i}
								type="button"
								onClick={() => go(i)}
								className={clsx(
									"inline-flex max-w-48 items-center gap-1 rounded-full px-2.5 py-1 text-xs transition-colors",
									current ? "bg-ember-500/10 font-semibold text-ember-500 ring-1 ring-ember-500 ring-inset" : clsx("bg-ink-800 font-medium hover:text-ink-100", done ? "text-ink-200" : "text-ink-500"),
								)}
							>
								{done && !current ? <Check className="size-3 shrink-0 text-green-500" strokeWidth={3} /> : <span className="font-mono">{i + 1}</span>}
								<span className="truncate">{q.header || q.question}</span>
							</button>
						);
					})}
					<span className="ml-auto font-mono text-xs text-ink-500">
						{page + 1} / {questions.length}
					</span>
				</div>
			)}
			<div className="text-base font-semibold text-ink-100 [overflow-wrap:anywhere]">{question.question}</div>
			<div className="mt-2.5 grid gap-2">
				{question.options.map((o, i) => {
					const on = pick?.kind === "option" && pick.index === i;
					return (
						<button
							key={`${page}-${i}`}
							type="button"
							onClick={() => chooseOption(i)}
							aria-pressed={on}
							className={clsx("flex w-full items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors", on ? "border-ember-500 bg-ember-500/[0.07]" : "border-ink-700 hover:border-ink-500")}
						>
							<span className={clsx("grid size-6 shrink-0 place-items-center rounded-md font-mono text-xs", on ? "bg-ember-500 text-white" : "bg-ink-800 text-ink-300")}>{i + 1}</span>
							<span className="min-w-0 [overflow-wrap:anywhere]">
								<span className={clsx("block text-sm text-ink-100", on ? "font-semibold" : "font-medium")}>{o.label}</span>
								{o.description && <span className="mt-0.5 block text-xs text-ink-500">{o.description}</span>}
							</span>
						</button>
					);
				})}
				<OtherRow
					key={`other-${page}`}
					n={question.options.length + 1}
					pick={pick}
					inputRef={otherRef}
					onChoose={chooseOther}
					onText={(text) => setPick({ kind: "other", text })}
					label={t("other")}
					hint={t("otherHint")}
					placeholder={t("otherPlaceholder")}
				/>
			</div>
			<div className="mt-4 flex items-center justify-between gap-3 border-t border-ink-800 pt-3">
				<span className="min-w-0 text-xs text-ink-500">{hint}</span>
				<span className="flex shrink-0 gap-2">
					{paged && (
						<button type="button" disabled={page === 0} onClick={() => go(page - 1)} className="rounded-lg bg-ink-800 px-3.5 py-1.5 text-sm font-semibold text-ink-200 disabled:text-ink-500">
							{t("prev")}
						</button>
					)}
					{paged && !last ? (
						<button type="button" onClick={() => go(page + 1)} className={clsx("rounded-lg px-3.5 py-1.5 text-sm font-semibold", answered(pick) ? "bg-ember-500 text-white" : "bg-ink-800 text-ink-200")}>
							{t("next")}
						</button>
					) : (
						<button type="button" disabled={left > 0 || busy} onClick={() => void submit()} className="rounded-lg bg-ember-500 px-3.5 py-1.5 text-sm font-semibold text-white disabled:bg-ink-800 disabled:text-ink-500">
							{!paged ? t("submit") : left > 0 ? t("missing", { n: left }) : t("submitAll", { n: questions.length })}
						</button>
					)}
				</span>
			</div>
		</div>
	);
}

interface OtherRowProps {
	n: number;
	pick: Pick | undefined;
	inputRef: React.RefObject<HTMLInputElement | null>;
	onChoose: () => void;
	onText: (text: string) => void;
	label: string;
	hint: string;
	placeholder: string;
}

function OtherRow({ n, pick, inputRef, onChoose, onText, label, hint, placeholder }: OtherRowProps) {
	const on = pick?.kind === "other";
	return (
		<div className={clsx("rounded-lg border px-3 py-2.5 transition-colors", on ? "border-ember-500 bg-ember-500/[0.07]" : "border-ink-700 hover:border-ink-500")}>
			<button type="button" onClick={onChoose} aria-pressed={on} aria-keyshortcuts={String(n)} className="flex w-full items-center gap-3 text-left">
				<span className={clsx("grid size-6 shrink-0 place-items-center rounded-md", on ? "bg-ember-500 text-white" : "bg-ink-800 text-ink-300")}>
					<Pencil className="size-3" />
				</span>
				<span className={clsx("text-sm text-ink-100", on ? "font-semibold" : "font-medium")}>{label}</span>
				{!on && <span className="text-xs text-ink-500">{hint}</span>}
			</button>
			{on && (
				<input
					ref={inputRef}
					value={pick.text}
					onChange={(e) => onText(e.target.value)}
					placeholder={placeholder}
					maxLength={2000}
					className="mt-2 ml-9 block w-[calc(100%-2.25rem)] rounded-lg border border-ember-500 bg-pop px-3 py-2 text-sm text-ink-100 shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-ember-500)_15%,transparent)] outline-none placeholder:text-ink-500"
				/>
			)}
		</div>
	);
}

/** Questions of a finished call: from the result details, else from what the model sent. */
export function choiceQuestionsOf(details: unknown, args: unknown): ChoiceQuestion[] {
	const fromDetails = (details as { choice?: { questions?: ChoiceQuestion[] } } | undefined)?.choice?.questions;
	if (Array.isArray(fromDetails)) return fromDetails;
	try {
		return parseChoiceQuestions(args);
	} catch {
		return [];
	}
}

/** The answered (or dropped) question, folded into the turn like a tool row. */
export function ChoiceRecord({ questions, outcome }: { questions: ChoiceQuestion[]; outcome: ChoiceOutcome }) {
	const t = useT(M);
	const rows: { q: string; a: string; other?: boolean }[] =
		outcome.kind === "answered"
			? outcome.answers.map((a, i) => ({ q: a.header || questions[i]?.header || a.question, a: a.answer, other: a.other }))
			: outcome.kind === "replied"
				? [{ q: questions.length === 1 ? (questions[0]?.question ?? "") : "", a: outcome.text }]
				: questions.map((q) => ({ q: q.question, a: "" }));
	const title = outcome.kind === "answered" ? t("answered", { n: outcome.answers.length }) : t(outcome.kind);
	return (
		<div className="overflow-hidden rounded-xl border hairline">
			<div className="flex items-start gap-2.5 px-3.5 py-2">
				<span className="mt-0.5 grid size-4 shrink-0 place-items-center text-ink-500">
					<Check className="size-3.5" strokeWidth={2.5} />
				</span>
				<span className="min-w-0 flex-1">
					<span className="block text-sm text-ink-400">{title}</span>
					{rows.map((r, i) => (
						<span key={i} className="mt-1 flex min-w-0 gap-2 text-xs">
							{r.q && <span className="max-w-[40%] shrink-0 truncate text-ink-500">{r.q}</span>}
							{r.q && r.a && <span className="text-ink-500">→</span>}
							{r.a && (
								<span className="min-w-0 whitespace-pre-wrap text-ink-200 [overflow-wrap:anywhere]">
									{r.other && <span className="text-ink-500">{t("otherPrefix")}</span>}
									{r.a}
								</span>
							)}
						</span>
					))}
				</span>
			</div>
		</div>
	);
}
