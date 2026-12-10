import clsx from "clsx";
import { BookOpen, LoaderCircle, Plus, Settings2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { confirmDialog } from "../../lib/dialogs.ts";
import { toast } from "../../lib/store.ts";
import { Badge, Button, Empty, Input, Select } from "../ui.tsx";
import { type StudioJob } from "./api.ts";
import { PaneLayout } from "./layout.tsx";
import { type ChapterMeta, type Novel, novelApi } from "./novelApi.ts";
import { N } from "./novelCopy.ts";
import { ChapterSettings, ForeshadowPanel, PlotPanel, ReviewPanel, WritingSettings, startJob } from "./NovelSide.tsx";
import { NovelSetup } from "./NovelSetup.tsx";
import type { PaneProps, SubListProps } from "./sections.tsx";
import { activeJobs, useNovel } from "./useNovel.ts";

export const SETUP = "setup";

const STATUS_TONE = { draft: "muted", reviewed: "sky", final: "moss" } as const;

export function StatusBadge({ status }: { status: ChapterMeta["status"] }) {
	const t = useT(N);
	return <Badge tone={STATUS_TONE[status]}>{status === "draft" ? t("stDraft") : status === "reviewed" ? t("stReviewed") : t("stFinal")}</Badge>;
}

/** The left column under "Novel": the setup entry and the chapters. */
export function NovelSubList({ workspace, work, item, onPick, jobs }: SubListProps) {
	const t = useT(N);
	const { chapters } = useNovel(workspace, work, jobs);
	const next = (chapters.at(-1)?.number ?? 0) + 1;
	const running = (n: number) => activeJobs(jobs, work, "novel.chapter", n).length > 0 || activeJobs(jobs, work, "novel.batch").some((j) => (j.progress?.note ?? "").startsWith(`第 ${n} 章`));
	const row = (on: boolean) => clsx("flex min-h-8 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors max-md:min-h-11", on ? "bg-[rgb(var(--hair)/0.08)] text-ink-100" : "text-ink-300 hover:bg-[rgb(var(--hair)/0.05)]");
	return (
		<>
			<div className="flex items-center px-4 pt-3.5 pb-1.5">
				<p className="flex-1 text-xs font-semibold text-ink-500">{t("chapters")}</p>
				<button type="button" onClick={() => onPick(String(next))} title={t("newChapter")} aria-label={t("newChapter")} className="rounded-md p-1 text-ink-400 hover:bg-ink-800 hover:text-ink-100">
					<Plus className="size-3.5" />
				</button>
			</div>
			<div className="space-y-0.5 px-2">
				<button type="button" onClick={() => onPick(SETUP)} className={row(item === SETUP || item === null)}>
					<Settings2 className="size-4 text-ink-400" />
					{t("setup")}
				</button>
				{chapters.map((c) => (
					<button key={c.number} type="button" onClick={() => onPick(String(c.number))} className={row(item === String(c.number))}>
						<span className="min-w-0 flex-1 truncate">{c.title}</span>
						{running(c.number) ? (
							<Badge tone="ember">
								<LoaderCircle className="mr-1 size-3 animate-spin" />
								{t("running")}
							</Badge>
						) : (
							<StatusBadge status={c.status} />
						)}
					</button>
				))}
				{item && item !== SETUP && !chapters.some((c) => String(c.number) === item) && (
					<button type="button" className={row(true)}>
						<span className="flex-1 truncate">{t("chapterN", { n: item })}</span>
						<Badge>{t("stNone")}</Badge>
					</button>
				)}
			</div>
		</>
	);
}

export function NovelPane({ workspace, work, item, jobs }: PaneProps) {
	const t = useT(N);
	const state = useNovel(workspace, work.name, jobs);
	const { novel, chapters, reload, setNovel } = state;
	if (!novel) return <PaneLayout title={t("setup")}>{null}</PaneLayout>;
	const common = { workspace, work: work.name, novel, chapters, jobs, reload, setNovel };
	if (!item || item === SETUP) return <NovelSetup {...common} />;
	const n = Number(item);
	if (!Number.isInteger(n) || n < 1) return <NovelSetup {...common} />;
	return <ChapterEditor key={n} {...common} number={n} title={work.title} />;
}

interface EditorProps {
	workspace: string;
	work: string;
	novel: Novel;
	chapters: ChapterMeta[];
	jobs: StudioJob[];
	reload: () => void;
	setNovel: (n: Novel) => void;
	number: number;
	title: string;
}

function ChapterEditor(p: EditorProps) {
	const t = useT(N);
	const meta = p.chapters.find((c) => c.number === p.number);
	const [text, setText] = useState<string | undefined>();
	const [title, setTitle] = useState("");
	const [saved, setSaved] = useState("");
	const [brief, setBrief] = useState("");
	const [busy, setBusy] = useState(false);
	const area = useRef<HTMLTextAreaElement>(null);
	const [sel, setSel] = useState<{ start: number; end: number } | null>(null);
	const [rewriting, setRewriting] = useState(false);

	const load = useCallback(async () => {
		const r = await novelApi.chapter(p.workspace, p.work, p.number);
		if (!r) return;
		const body = r.chapter?.text ?? "";
		setText(body);
		setSaved(body);
		setTitle(r.chapter?.meta.title ?? "");
	}, [p.workspace, p.work, p.number]);
	useEffect(() => void load(), [load]);

	// A job rewrote the file: take the new text unless the user has unsaved edits.
	const stamp = meta?.updatedAt ?? 0;
	const lastStamp = useRef(stamp);
	useEffect(() => {
		if (stamp === lastStamp.current) return;
		lastStamp.current = stamp;
		if (text === saved) void load();
	}, [stamp, text, saved, load]);

	// The page scrolls, not the box: grow it to fit what is written.
	useEffect(() => {
		const el = area.current;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${Math.max(el.scrollHeight, 360)}px`;
	}, [text]);

	const dirty = text !== undefined && text !== saved;
	const running = activeJobs(p.jobs, p.work, "novel.chapter", p.number).length > 0 || activeJobs(p.jobs, p.work, "novel.fix", p.number).length > 0 || activeJobs(p.jobs, p.work, "novel.polish", p.number).length > 0;
	const batchHere = activeJobs(p.jobs, p.work, "novel.batch").some((j) => (j.progress?.note ?? "").startsWith(`第 ${p.number} 章`));
	const empty = !meta && !text;

	const save = async () => {
		if (text === undefined) return;
		setBusy(true);
		const r = await novelApi.saveChapter(p.workspace, p.work, p.number, { text, ...(title.trim() ? { title: title.trim() } : {}) });
		setBusy(false);
		if (r) {
			setSaved(text);
			toast(t("saved"));
			p.reload();
		}
	};
	const rewrite = async (mode: "rewrite" | "expand" | "polish" | "rephrase") => {
		if (!sel || text === undefined) return;
		const chosen = text.slice(sel.start, sel.end);
		setRewriting(true);
		const r = await novelApi.rewrite(p.workspace, p.work, p.number, chosen, mode);
		setRewriting(false);
		if (!r) return;
		setText(text.slice(0, sel.start) + r.text + text.slice(sel.end));
		setSel(null);
		toast(t("selDone"));
	};

	const side = (
		<>
			<ChapterSettings {...p} chapter={p.number} brief={brief} setBrief={setBrief} />
			<PlotPanel {...p} chapter={p.number} />
			<ForeshadowPanel {...p} />
			<ReviewPanel {...p} chapter={p.number} />
			<WritingSettings {...p} />
		</>
	);

	return (
		<PaneLayout
			title={meta?.title ?? t("chapterN", { n: p.number })}
			state={meta ? <StatusBadge status={meta.status} /> : <Badge>{t("stNone")}</Badge>}
			meta={meta ? t("chapterWords", { n: meta.words }) : undefined}
			side={side}
			actions={
				<>
					{dirty && (
						<Button variant="outline" disabled={busy} onClick={() => void save()}>
							{t("save")}
						</Button>
					)}
					<Button variant="accent" disabled={running || batchHere || dirty} title={dirty ? t("unsaved") : undefined} onClick={() => void startJob(p, "novel.chapter", { number: p.number, brief: brief || undefined }, t("started", { title: t("chapterN", { n: p.number }) }))}>
						{(running || batchHere) && <LoaderCircle className="size-3.5 animate-spin" />}
						{meta ? t("rewrite") : t("generate")}
					</Button>
				</>
			}
		>
			{text === undefined ? null : empty && !p.novel.blueprint && !p.novel.premise ? (
				<Empty icon={<BookOpen className="size-5" />} title={t("needInit")}>
					{t("needInitHint")}
				</Empty>
			) : (
				<div className="mx-auto max-w-3xl px-6 py-6 max-md:px-4">
					<div className="mb-3 flex flex-wrap items-center gap-2">
						<div className="min-w-0 flex-1">
							<Input aria-label={t("titleLabel")} value={title} placeholder={t("chapterN", { n: p.number })} onChange={(e) => setTitle(e.target.value)} />
						</div>
						{meta && (
							<Select
								className="w-28"
								aria-label={t("status")}
								value={meta.status}
								onChange={async (e) => {
									const r = await novelApi.saveChapter(p.workspace, p.work, p.number, { status: e.target.value as ChapterMeta["status"] });
									if (r) p.reload();
								}}
							>
								<option value="draft">{t("stDraft")}</option>
								<option value="reviewed">{t("stReviewed")}</option>
								<option value="final">{t("stFinal")}</option>
							</Select>
						)}
						{meta && (
							<Button variant="ghost" disabled={running} onClick={() => void startJob(p, "novel.polish", { number: p.number }, t("started", { title: t("polish") }))}>
								{t("polish")}
							</Button>
						)}
						{meta && (
							<Button
								variant="danger"
								onClick={async () => {
									if (!(await confirmDialog(t("deleteConfirm", { n: p.number }), { danger: true }))) return;
									if (await novelApi.deleteChapter(p.workspace, p.work, p.number)) p.reload();
								}}
							>
								{t("deleteChapter")}
							</Button>
						)}
					</div>
					{sel && sel.end > sel.start && (
						<div className="mb-2 inline-flex animate-pop gap-0.5 rounded-[10px] border hairline bg-pop p-1">
							{(["rewrite", "expand", "polish", "rephrase"] as const).map((m) => (
								<Button key={m} variant="ghost" className="px-2.5 py-0.5 text-xs" disabled={rewriting} onClick={() => void rewrite(m)}>
									{rewriting ? <LoaderCircle className="size-3 animate-spin" /> : null}
									{t(m === "rewrite" ? "selRewrite" : m === "expand" ? "selExpand" : m === "polish" ? "selPolish" : "selRephrase")}
								</Button>
							))}
						</div>
					)}
					{empty && !dirty && text === "" && <p className="mb-2 text-xs text-ink-500">{t("emptyChapterHint")}</p>}
					<textarea
						ref={area}
						value={text}
						onChange={(e) => setText(e.target.value)}
						onSelect={(e) => {
							const el = e.currentTarget;
							setSel(el.selectionEnd > el.selectionStart ? { start: el.selectionStart, end: el.selectionEnd } : null);
						}}
						onKeyDown={(e) => {
							if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
								e.preventDefault();
								void save();
							}
						}}
						spellCheck={false}
						placeholder={t("emptyChapter")}
						className="w-full resize-none overflow-hidden rounded-[10px] border border-transparent bg-transparent p-0 font-sans text-lg leading-[1.9] text-ink-200 placeholder:text-ink-600 focus:outline-none"
					/>
				</div>
			)}
		</PaneLayout>
	);
}
