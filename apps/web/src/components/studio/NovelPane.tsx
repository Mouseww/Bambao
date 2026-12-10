import clsx from "clsx";
import { BookOpen, Ellipsis, LoaderCircle, Plus, Settings2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { showContextMenu } from "../../lib/contextMenu.ts";
import { confirmDialog, promptDialog } from "../../lib/dialogs.ts";
import { toast } from "../../lib/store.ts";
import { Badge, Button, Empty } from "../ui.tsx";
import { type StudioJob } from "./api.ts";
import { PaneLayout, type SideTab } from "./layout.tsx";
import { type ChapterMeta, type Novel, novelApi } from "./novelApi.ts";
import { N } from "./novelCopy.ts";
import { ChapterCast, ChapterSettings, DueForeshadows, ForeshadowPanel, PlotPanel, ReviewPanel, startJob } from "./NovelSide.tsx";
import { NovelSetup } from "./NovelSetup.tsx";
import type { PaneProps, SubListProps } from "./sections.tsx";
import { activeJobs, useNovel } from "./useNovel.ts";

export const SETUP = "setup";
const GOAL_KEY = "bambao.studio.dailyGoal";

const STATUS_TONE = { draft: "muted", reviewed: "sky", final: "moss" } as const;

export function StatusBadge({ status }: { status: ChapterMeta["status"] }) {
	const t = useT(N);
	return <Badge tone={STATUS_TONE[status]}>{status === "draft" ? t("stDraft") : status === "reviewed" ? t("stReviewed") : t("stFinal")}</Badge>;
}

/** The left column under "Novel": the setup entry and the chapters, laid out like the contents page of a book. */
export function NovelSubList({ workspace, work, item, onPick, jobs }: SubListProps) {
	const t = useT(N);
	const { novel, chapters } = useNovel(workspace, work, jobs);
	const next = (chapters.at(-1)?.number ?? 0) + 1;
	const planned = Math.max(...(novel?.volumes.map((v) => v.endChapter ?? 0) ?? [0]), chapters.length);
	const running = (n: number) => activeJobs(jobs, work, "novel.chapter", n).length > 0 || activeJobs(jobs, work, "novel.batch").some((j) => (j.progress?.note ?? "").startsWith(`第 ${n} 章`));
	const row = (on: boolean) => clsx("mx-2 flex min-h-8 w-[calc(100%-1rem)] items-baseline gap-1.5 rounded-[10px] px-2.5 py-[7px] text-left transition-colors max-md:min-h-11", on ? "bg-[color-mix(in_srgb,var(--daiqing)_10%,transparent)] font-semibold text-[var(--daiqing)]" : "text-ink-200 hover:bg-[rgb(var(--hair)/0.05)]");
	const dot = (status: ChapterMeta["status"], run: boolean) => (run ? "bg-[#12a566] animate-breathe" : status === "final" ? "bg-[var(--zhusha)]" : status === "reviewed" ? "bg-[var(--daiqing)]" : "bg-ink-600");
	const words = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
	return (
		<>
			<div className="flex items-center px-[18px] pt-4 pb-1.5">
				<p className="flex-1 text-xs font-semibold text-ink-500">{t("tocTitle")}</p>
				{planned > 0 && <span className="mr-1 text-xs text-ink-600">{chapters.length} / {planned}</span>}
				<button type="button" onClick={() => onPick(String(next))} title={t("newChapter")} aria-label={t("newChapter")} className="rounded-md p-1 text-ink-400 hover:bg-ink-800 hover:text-ink-100">
					<Plus className="size-3.5" />
				</button>
			</div>
			<button type="button" onClick={() => onPick(SETUP)} className={clsx(row(item === SETUP || item === null), "mb-1 items-center font-sans")}>
				<Settings2 className="size-3.5 text-ink-400" />
				{t("setup")}
			</button>
			{chapters.map((c) => (
				<button key={c.number} type="button" onClick={() => onPick(String(c.number))} className={clsx(row(item === String(c.number)), "serif text-[13.5px]")}>
					<span className="min-w-0 truncate">{c.title}</span>
					<span className="toc-lead" />
					<span className="font-sans text-xs font-normal text-ink-600">{c.words > 0 ? words(c.words) : ""}</span>
					<span className={clsx("size-[7px] shrink-0 self-center rounded-full", dot(c.status, running(c.number)))} title={c.status === "final" ? t("stFinal") : c.status === "reviewed" ? t("stReviewed") : t("stDraft")} />
				</button>
			))}
			{item && item !== SETUP && !chapters.some((c) => String(c.number) === item) && (
				<button type="button" className={clsx(row(true), "serif")}>
					<span className="flex-1 truncate">{t("chapterN", { n: item })}</span>
					<Badge>{t("stNone")}</Badge>
				</button>
			)}
		</>
	);
}

export function NovelPane({ workspace, work, item, jobs }: PaneProps) {
	const t = useT(N);
	const state = useNovel(workspace, work.name, jobs);
	const { novel, chapters, reload, setNovel } = state;
	if (!novel) return <PaneLayout title={t("setup")}>{null}</PaneLayout>;
	const common = { workspace, work: work.name, novel, chapters, jobs, reload, setNovel };
	if (!item || item === SETUP) return <NovelSetup {...common} workName={work.name} title={work.title} genre={work.genre} />;
	const n = Number(item);
	if (!Number.isInteger(n) || n < 1) return <NovelSetup {...common} workName={work.name} title={work.title} genre={work.genre} />;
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
		el.style.height = `${Math.max(el.scrollHeight, 350)}px`;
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

	const open = p.novel.foreshadows.filter((f) => f.status === "open").length;
	const issues = meta?.issues?.length ?? 0;
	const sideTabs: SideTab[] = [
		{
			id: "chapter",
			label: t("tabChapter"),
			node: (
				<>
					<ChapterSettings {...p} chapter={p.number} brief={brief} setBrief={setBrief} />
					<ChapterCast novel={p.novel} text={text ?? ""} />
					<DueForeshadows novel={p.novel} chapter={p.number} />
				</>
			),
		},
		{ id: "plots", label: t("plots"), node: <PlotPanel {...p} chapter={p.number} /> },
		{ id: "review", label: t("review"), count: issues, tone: "rose", node: <ReviewPanel {...p} chapter={p.number} /> },
		{ id: "foreshadow", label: t("foreshadows"), count: open, node: <ForeshadowPanel {...p} /> },
	];

	// Words written today, as far as the chapter list shows: chapters touched today, counted whole. A rough gauge, not a ledger.
	const startOfDay = new Date().setHours(0, 0, 0, 0);
	const today = p.chapters.filter((c) => c.updatedAt >= startOfDay).reduce((n, c) => n + c.words, 0);
	const [goal, setGoal] = useState(() => Number(localStorage.getItem(GOAL_KEY)) || 3000);
	const pickGoal = async () => {
		const v = Number(await promptDialog(t("goalPrompt"), String(goal)));
		if (!Number.isFinite(v) || v < 100) return;
		setGoal(Math.round(v));
		localStorage.setItem(GOAL_KEY, String(Math.round(v)));
	};
	const nextStatus: Record<ChapterMeta["status"], ChapterMeta["status"]> = { draft: "reviewed", reviewed: "final", final: "draft" };
	const moreMenu = (e: React.MouseEvent<HTMLElement>) => {
		const r = e.currentTarget.getBoundingClientRect();
		showContextMenu(r.right - 160, r.bottom + 4, [
			{ label: t("polish"), run: () => void startJob(p, "novel.polish", { number: p.number }, t("started", { title: t("polish") })) },
			{
				label: t("deleteChapter"),
				danger: true,
				run: () =>
					void (async () => {
						if (!(await confirmDialog(t("deleteConfirm", { n: p.number }), { danger: true }))) return;
						if (await novelApi.deleteChapter(p.workspace, p.work, p.number)) p.reload();
					})(),
			},
		]);
	};

	return (
		<PaneLayout
			title={meta?.title ?? t("chapterN", { n: p.number })}
			state={meta ? undefined : <Badge>{t("stNone")}</Badge>}
			meta={meta ? `${t("chapterWords", { n: meta.words })}, ${dirty ? t("unsaved") : t("saved")}` : undefined}
			sideTabs={sideTabs}
			accent="daiqing"
			actions={
				<>
					<button type="button" onClick={() => void pickGoal()} title={t("goalPrompt")} className="mr-1 flex items-center gap-2 rounded-md px-1.5 py-1 text-xs text-ink-400 hover:bg-ink-800 max-lg:hidden">
						<span className="goal-ring" style={{ "--p": Math.min(100, Math.round((today / goal) * 100)) } as React.CSSProperties} />
						{t("dailyGoal", { done: today.toLocaleString(), goal: goal.toLocaleString() })}
					</button>
					{dirty && (
						<Button variant="outline" disabled={busy} onClick={() => void save()}>
							{t("save")}
						</Button>
					)}
					{meta && (
						<button type="button" onClick={moreMenu} aria-label={t("more")} className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100">
							<Ellipsis className="size-4" />
						</button>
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
				<div className="px-6 pt-6 pb-10 max-md:px-2">
					{sel && sel.end > sel.start && (
						<div className="sticky top-2 z-10 mx-auto mb-2 flex w-fit animate-pop gap-0.5 rounded-[10px] border hairline bg-pop p-1 shadow-lg">
							{(["rewrite", "expand", "polish", "rephrase"] as const).map((m) => (
								<Button key={m} variant="ghost" className="px-2.5 py-0.5 text-xs" disabled={rewriting} onClick={() => void rewrite(m)}>
									{rewriting ? <LoaderCircle className="size-3 animate-spin" /> : null}
									{t(m === "rewrite" ? "selRewrite" : m === "expand" ? "selExpand" : m === "polish" ? "selPolish" : "selRephrase")}
								</Button>
							))}
						</div>
					)}
					<div className="sheet lined relative mx-auto w-full max-w-[640px] px-14 pt-[52px] pb-12 max-md:px-6">
						{meta && (
							<button
								type="button"
								onClick={async () => {
									const r = await novelApi.saveChapter(p.workspace, p.work, p.number, { status: nextStatus[meta.status] });
									if (r) p.reload();
								}}
								title={t("stampHint")}
								className="absolute top-7 right-7"
							>
								<span className="stamp" data-tone={meta.status === "reviewed" ? "daiqing" : meta.status === "draft" ? "mute" : undefined}>
									{[...(meta.status === "draft" ? t("stDraft") : meta.status === "reviewed" ? t("stReviewed") : t("stFinal"))].map((ch, i) => (
										<span key={i} className="block">
											{ch}
										</span>
									))}
								</span>
							</button>
						)}
						<input
							aria-label={t("titleLabel")}
							value={title}
							placeholder={t("chapterN", { n: p.number })}
							onChange={(e) => setTitle(e.target.value)}
							className="serif mb-[35px] block h-[35px] w-full bg-transparent text-center text-[27px] leading-[35px] font-bold tracking-[0.06em] text-[var(--prose)] placeholder:text-ink-600 focus:outline-none"
						/>
						{empty && !dirty && text === "" && <p className="mb-2 text-center text-xs text-ink-500">{t("emptyChapterHint")}</p>}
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
							className="sheet-area placeholder:text-ink-600"
						/>
					</div>
				</div>
			)}
		</PaneLayout>
	);
}
