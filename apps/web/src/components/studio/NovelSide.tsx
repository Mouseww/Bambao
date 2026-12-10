import { LoaderCircle } from "lucide-react";
import { useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { toast, useStore } from "../../lib/store.ts";
import { Badge, Button, Field, Input, Select, Textarea } from "../ui.tsx";
import type { StudioJob } from "./api.ts";
import { type ChapterMeta, type Novel, type NovelSettings, novelApi } from "./novelApi.ts";
import { N } from "./novelCopy.ts";
import { Face, PersonChip } from "./people.tsx";
import { activeJobs } from "./useNovel.ts";

interface Ctx {
	workspace: string;
	work: string;
	novel: Novel;
	chapters: ChapterMeta[];
	jobs: StudioJob[];
	reload: () => void;
	setNovel: (n: Novel) => void;
}

const small = "px-2.5 py-0.5 text-xs";

/** The body of one side tab. The tab itself carries the title, so there is no collapsible header any more. */
function Panel({ children }: { children: React.ReactNode }) {
	return <div className="space-y-3">{children}</div>;
}

/** Who is in this chapter: the characters whose names appear in the text. */
export function ChapterCast({ novel, text }: { novel: Novel; text: string }) {
	const t = useT(N);
	const here = novel.characters.filter((c) => c.name && text.includes(c.name));
	return (
		<div>
			<span className="mb-1.5 block text-xs font-semibold text-ink-300">{t("cast")}</span>
			{here.length === 0 ? <p className="text-xs text-ink-500">{t("castEmpty")}</p> : <div className="flex flex-wrap gap-1.5">{here.map((c) => <PersonChip key={c.id} name={c.name} on title={c.role} />)}</div>}
		</div>
	);
}

/** Open foreshadows that are due about now: expected within the next few chapters, or already late. */
export function DueForeshadows({ novel, chapter }: { novel: Novel; chapter: number }) {
	const t = useT(N);
	const due = novel.foreshadows.filter((f) => f.status === "open" && f.expectedChapter !== undefined && f.expectedChapter <= chapter + 3).slice(0, 3);
	if (due.length === 0) return null;
	return (
		<div>
			<span className="mb-1.5 block text-xs font-semibold text-ink-300">{t("due")}</span>
			<div className="space-y-1.5">
				{due.map((f) => (
					<div key={f.id} className="rounded-r-lg border-l-[3px] bg-[color-mix(in_srgb,var(--zhusha)_8%,transparent)] px-2.5 py-1.5" style={{ borderColor: "var(--zhusha)" }}>
						<div className="serif text-sm font-semibold text-ink-100">{f.title}</div>
						<div className="mt-0.5 text-xs text-ink-500">{[f.plantedChapter && t("foreshadowPlanted", { n: f.plantedChapter }), f.expectedChapter && t("foreshadowExpect", { n: f.expectedChapter })].filter(Boolean).join(", ")}</div>
					</div>
				))}
			</div>
		</div>
	);
}

export { Face };

/** Starts a job and says so. */
export async function startJob(c: Pick<Ctx, "workspace" | "work">, kind: Parameters<typeof novelApi.run>[2], input: Record<string, unknown>, title: string): Promise<boolean> {
	const r = await novelApi.run(c.workspace, c.work, kind, input);
	if (r) toast(title);
	return !!r;
}

/** Saves one settings field at once (and on the server clamps it). */
export function useSettingsSave(c: Ctx) {
	return async (settings: Partial<NovelSettings>) => {
		const r = await novelApi.save(c.workspace, c.work, { settings });
		if (r) c.setNovel(r.novel);
	};
}

export function WritingSettings(c: Ctx) {
	const t = useT(N);
	const save = useSettingsSave(c);
	const s = c.novel.settings;
	const models = useStore((x) => x.models);
	const step = (k: keyof NovelSettings["steps"], label: string) => (
		<label key={k} className="flex items-center justify-between gap-2 py-1 text-sm text-ink-200">
			{label}
			<Select className="w-20" value={s.steps[k] ? "1" : "0"} onChange={(e) => void save({ steps: { ...s.steps, [k]: e.target.value === "1" } })}>
				<option value="1">{t("on")}</option>
				<option value="0">{t("off")}</option>
			</Select>
		</label>
	);
	return (
		<Panel>
			<div className="space-y-3">
				<Field label={t("targetWords")}>
					<Input type="number" min={300} step={100} defaultValue={s.targetWords} key={s.targetWords} onBlur={(e) => void save({ targetWords: Number(e.target.value) })} />
				</Field>
				<Field label={t("pov")}>
					<Input defaultValue={s.pov} key={s.pov} onBlur={(e) => void save({ pov: e.target.value })} />
				</Field>
				<Field label={t("recentFull")}>
					<Input type="number" min={0} max={10} defaultValue={s.recentFull} key={s.recentFull} onBlur={(e) => void save({ recentFull: Number(e.target.value) })} />
				</Field>
				<Field label={t("contextBudget")}>
					<Input type="number" min={4000} step={2000} defaultValue={s.contextBudget} key={s.contextBudget} onBlur={(e) => void save({ contextBudget: Number(e.target.value) })} />
				</Field>
				<Field label={t("model")}>
					<Select value={s.model ? `${s.model.provider}\u0000${s.model.id}` : ""} onChange={(e) => void save({ model: e.target.value ? { provider: e.target.value.split("\u0000")[0]!, id: e.target.value.split("\u0000")[1]! } : undefined })}>
						<option value="">{t("modelDefault")}</option>
						{models.map((m) => (
							<option key={`${m.provider}/${m.id}`} value={`${m.provider}\u0000${m.id}`}>
								{m.name || m.id}
							</option>
						))}
					</Select>
				</Field>
				<label className="flex items-center justify-between gap-2 text-sm text-ink-200">
					{t("reviewOn")}
					<Select className="w-20" value={s.review ? "1" : "0"} onChange={(e) => void save({ review: e.target.value === "1" })}>
						<option value="1">{t("on")}</option>
						<option value="0">{t("off")}</option>
					</Select>
				</label>
				<Field label={t("maxRetries")}>
					<Input type="number" min={0} max={5} defaultValue={s.maxRetries} key={s.maxRetries} onBlur={(e) => void save({ maxRetries: Number(e.target.value) })} />
				</Field>
				<div>
					<span className="mb-1 block text-xs font-semibold text-ink-300">{t("afterWrite")}</span>
					{step("summary", t("stepSummary"))}
					{step("structure", t("stepStructure"))}
					{step("foreshadow", t("stepForeshadow"))}
					{step("plotNext", t("stepPlotNext"))}
				</div>
			</div>
		</Panel>
	);
}

export function PlotPanel(c: Ctx & { chapter: number }) {
	const t = useT(N);
	const [guidance, setGuidance] = useState("");
	const plots = c.novel.plots.filter((p) => p.chapter === c.chapter);
	const running = activeJobs(c.jobs, c.work, "novel.plot", c.chapter).length > 0;
	const act = async (p: Promise<{ novel: Novel } | undefined>) => {
		const r = await p;
		if (r) c.setNovel(r.novel);
	};
	return (
		<Panel>
			<div className="space-y-2">
				{plots.length === 0 && <p className="text-xs text-ink-500">{t("plotsEmpty")}</p>}
				{plots.map((p, i) => (
					<div key={p.id} className="rounded-xl border hairline bg-ink-900 p-3">
						<div className="mb-1 flex items-center gap-1.5">
							<span className="text-xs font-semibold text-ink-300">{String.fromCharCode(65 + i)}</span>
							{p.selected && <Badge tone="moss">{t("plotPicked")}</Badge>}
							{p.score !== undefined && <Badge>{t("plotScore", { n: p.score })}</Badge>}
						</div>
						<p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-sm text-ink-200">{p.text}</p>
						{p.verdict && <p className="mt-1 text-xs text-ink-500">{p.verdict}</p>}
						<div className="mt-2 flex gap-1.5">
							{!p.selected && (
								<Button variant="outline" className={small} onClick={() => void act(novelApi.selectPlot(c.workspace, c.work, p.id))}>
									{t("plotPick")}
								</Button>
							)}
							<Button variant="ghost" className={small} onClick={() => void act(novelApi.deletePlot(c.workspace, c.work, p.id))}>
								{t("plotDelete")}
							</Button>
						</div>
					</div>
				))}
				<Field label={t("guidance")}>
					<Textarea rows={2} value={guidance} onChange={(e) => setGuidance(e.target.value)} />
				</Field>
				<Button variant="outline" className="w-full" disabled={running} onClick={() => void startJob(c, "novel.plot", { chapter: c.chapter, count: 3, guidance: guidance || undefined }, t("plotsRun", { n: c.chapter }))}>
					{running && <LoaderCircle className="size-3.5 animate-spin" />}
					{plots.length ? t("plotsAgain") : t("plotsRun", { n: c.chapter })}
				</Button>
			</div>
		</Panel>
	);
}

export function ForeshadowPanel(c: Ctx) {
	const t = useT(N);
	const list = c.novel.foreshadows;
	const open = list.filter((f) => f.status === "open");
	const setStatus = async (id: string, status: "open" | "resolved" | "dropped") => {
		const r = await novelApi.edit(c.workspace, c.work, "foreshadow", "upsert", { id, status });
		if (r) c.setNovel(r.novel);
	};
	return (
		<Panel>
			<div className="space-y-2">
				{list.length === 0 && <p className="text-xs text-ink-500">{t("foreshadowEmpty")}</p>}
				{list.map((f) => (
					<div key={f.id} className="rounded-xl border hairline bg-ink-900 p-3">
						<div className="flex items-center gap-1.5">
							<span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-100">{f.title}</span>
							<Badge tone={f.status === "open" ? "ember" : f.status === "resolved" ? "moss" : "muted"}>{f.status === "open" ? t("foreshadowOpen") : f.status === "resolved" ? t("foreshadowDone") : t("foreshadowDrop")}</Badge>
						</div>
						<p className="mt-1 text-xs text-ink-400">{f.detail}</p>
						<p className="mt-1 text-xs text-ink-500">
							{[f.plantedChapter && t("foreshadowPlanted", { n: f.plantedChapter }), f.expectedChapter && f.status === "open" && t("foreshadowExpect", { n: f.expectedChapter })].filter(Boolean).join(" · ")}
						</p>
						{f.status === "open" && (
							<div className="mt-2 flex gap-1.5">
								<Button variant="outline" className={small} onClick={() => void setStatus(f.id, "resolved")}>
									{t("foreshadowDone")}
								</Button>
								<Button variant="ghost" className={small} onClick={() => void setStatus(f.id, "dropped")}>
									{t("foreshadowDrop")}
								</Button>
							</div>
						)}
					</div>
				))}
			</div>
		</Panel>
	);
}

const SEV_TONE = { high: "rose", medium: "ember", low: "muted" } as const;

export function ReviewPanel(c: Ctx & { chapter: number }) {
	const t = useT(N);
	const meta = c.chapters.find((m) => m.number === c.chapter);
	const issues = meta?.issues ?? [];
	const [instruction, setInstruction] = useState("");
	const reviewing = activeJobs(c.jobs, c.work, "novel.review").length > 0;
	const fixing = activeJobs(c.jobs, c.work, "novel.fix", c.chapter).length > 0;
	const sev = (s: "high" | "medium" | "low") => (s === "high" ? t("sevHigh") : s === "medium" ? t("sevMedium") : t("sevLow"));
	return (
		<Panel>
			<div className="space-y-2">
				{meta?.note && (
					<p className="rounded-lg bg-rose-400/10 p-2 text-xs text-rose-400">
						{t("reviewNote")}：{meta.note}
					</p>
				)}
				{issues.length === 0 && !meta?.note && <p className="text-xs text-ink-500">{t("reviewNone")}</p>}
				{issues.map((i, k) => (
					<div key={k} className="rounded-xl border hairline bg-ink-900 p-3">
						<div className="mb-1 flex items-center gap-1.5">
							<Badge tone={SEV_TONE[i.severity]}>{sev(i.severity)}</Badge>
							<span className="text-xs text-ink-400">{i.type}</span>
						</div>
						<p className="text-sm text-ink-200">{i.desc}</p>
						{i.quote && <p className="mt-1 border-l-2 border-ink-700 pl-2 text-xs text-ink-500">{i.quote}</p>}
					</div>
				))}
				<Field label={t("reviewNote")} hint={t("reviewFixHint")}>
					<Textarea rows={2} value={instruction} onChange={(e) => setInstruction(e.target.value)} />
				</Field>
				<div className="flex gap-2">
					<Button variant="outline" className="flex-1" disabled={fixing || (issues.length === 0 && !instruction.trim())} onClick={() => void startJob(c, "novel.fix", { number: c.chapter, instruction: instruction || undefined }, t("started", { title: t("reviewFix") }))}>
						{fixing && <LoaderCircle className="size-3.5 animate-spin" />}
						{t("reviewFix")}
					</Button>
					<Button variant="ghost" disabled={reviewing} onClick={() => void startJob(c, "novel.review", {}, t("started", { title: t("reviewAll") }))}>
						{reviewing && <LoaderCircle className="size-3.5 animate-spin" />}
						{t("reviewAll")}
					</Button>
				</div>
			</div>
		</Panel>
	);
}

export function ChapterSettings(c: Ctx & { chapter: number; brief: string; setBrief: (s: string) => void }) {
	const t = useT(N);
	const [count, setCount] = useState(3);
	const next = (c.chapters.at(-1)?.number ?? 0) + 1;
	const batching = activeJobs(c.jobs, c.work, "novel.batch").length > 0;
	return (
		<Panel>
			<div className="space-y-3">
				<Field label={t("brief")} hint={t("briefHint")}>
					<Textarea rows={3} value={c.brief} onChange={(e) => c.setBrief(e.target.value)} />
				</Field>
				<div className="rounded-xl border hairline p-3">
					<p className="mb-2 text-xs font-semibold text-ink-300">{t("autoWrite")}</p>
					<div className="flex items-end gap-2">
						<Field label={t("autoCount")}>
							<Input type="number" min={1} max={50} value={count} onChange={(e) => setCount(Math.max(1, Math.min(50, Number(e.target.value) || 1)))} />
						</Field>
						<Button variant="outline" disabled={batching} onClick={() => void startJob(c, "novel.batch", { from: next, count }, t("started", { title: t("autoWrite") }))}>
							{batching && <LoaderCircle className="size-3.5 animate-spin" />}
							{t("autoStart")}
						</Button>
					</div>
					<p className="mt-2 text-xs text-ink-500">{t("autoHint", { n: next })}</p>
				</div>
			</div>
		</Panel>
	);
}
