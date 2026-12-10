import clsx from "clsx";
import { ListChecks } from "lucide-react";
import { useState } from "react";
import { defineMessages, useT } from "../../lib/i18n.ts";
import { Button, Empty } from "../ui.tsx";
import { type StudioJob, studioApi } from "./api.ts";
import { S } from "./copy.ts";
import { JobBadge, PaneLayout } from "./layout.tsx";

const J = defineMessages({
	zh: { login: "没有登录 Bambao Center，用不了默认模型。去设置里登录后重试", generic: "出错了", kNovel: "写作", kComic: "漫画", kVideo: "视频", kPublish: "发布", tileNovel: "文", tileComic: "画", tileVideo: "影", tilePublish: "发" },
	en: { login: "Not signed in to Bambao Center, so the default model is unavailable. Sign in from Settings and retry", generic: "Something went wrong", kNovel: "Writing", kComic: "Comic", kVideo: "Video", kPublish: "Publish", tileNovel: "文", tileComic: "画", tileVideo: "影", tilePublish: "发" },
});

const KINDS = { novel: "Novel", comic: "Comic", video: "Video", publish: "Publish" } as const;
type KindKey = keyof typeof KINDS;
const kindOf = (kind: string): KindKey => {
	const head = kind.split(".")[0] ?? "";
	return head in KINDS ? (head as KindKey) : "novel";
};
const TILE: Record<KindKey, string> = { novel: "var(--daiqing, #2f5d62)", comic: "var(--tenghuang, #a8730a)", video: "var(--dian, #3e4f8a)", publish: "var(--zhusha, #b8352a)" };

type Filter = "all" | "running" | "needsYou" | "failed";

const matches = (j: StudioJob, f: Filter): boolean => (f === "all" ? true : f === "running" ? j.status === "running" : f === "failed" ? j.status === "failed" : j.status === "paused" && !!j.needsUser);

export function JobsPane({ workspace, jobs, work }: { workspace: string; jobs: StudioJob[]; work?: string }) {
	const t = useT(S);
	const [filter, setFilter] = useState<Filter>("all");
	const mine = work ? jobs.filter((j) => j.work === work) : jobs;
	const shown = mine.filter((j) => matches(j, filter));
	const running = mine.filter((j) => j.status === "running").length;
	const act = (action: "pause" | "resume" | "cancel" | "retry", id: string) => void studioApi.jobAction(workspace, action, id);
	const small = "px-2.5 py-0.5 text-xs";

	const count = (f: Filter) => mine.filter((j) => matches(j, f)).length;
	const FILTERS: [Filter, "filterAll" | "filterRunning" | "filterNeedsYou" | "filterFailed"][] = [
		["all", "filterAll"],
		["running", "filterRunning"],
		["needsYou", "filterNeedsYou"],
		["failed", "filterFailed"],
	];
	const tabs = (
		<div role="tablist" className="flex items-center gap-0.5 rounded-lg bg-[rgb(var(--hair)/0.06)] p-0.5">
			{FILTERS.map(([f, key]) => (
				<button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={clsx("rounded-md px-2.5 py-1 text-xs transition-colors", filter === f ? "bg-pop font-semibold text-ink-100 shadow-sm" : "text-ink-400 hover:text-ink-100")}>
					{t(key)}
					<span className="ml-1 text-ink-500">{count(f)}</span>
				</button>
			))}
		</div>
	);
	const humanError = (e: string): string => (/centerNotLoggedIn/i.test(e) ? j("login") : e);
	const j = useT(J);

	return (
		<PaneLayout title={t("tasks")} accent="zhusha" meta={running > 0 ? t("jobsRunning", { n: running }) : undefined} actions={tabs}>
			{shown.length === 0 ? (
				<Empty icon={<ListChecks className="size-5" />} title={t("noJobs")}>
					<p className="max-w-xs text-xs text-ink-500">{t("noJobsHint")}</p>
				</Empty>
			) : (
				<div className="mx-auto max-w-3xl space-y-2 p-4 max-md:p-3">
					{shown.map((job) => {
						const k = kindOf(job.kind);
						return (
						<div key={job.id} className="flex gap-3 rounded-xl border hairline bg-ink-900 p-3">
							<span className="grid size-9 shrink-0 place-items-center rounded-lg text-base font-bold text-white" style={{ background: TILE[k] }} aria-hidden>
								{j(`tile${KINDS[k]}` as "tileNovel")}
							</span>
							<div className="min-w-0 flex-1">
							<div className="flex items-center gap-2">
								<span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-100">{job.title}</span>
								<JobBadge job={job} />
							</div>
							<p className="mt-0.5 truncate text-xs text-ink-500">
								{job.work} · {j(`k${KINDS[k]}` as "kNovel")}
								{job.progress?.note ? ` · ${job.progress.note}` : ""}
							</p>
							{job.status === "running" && job.progress && job.progress.total > 0 && (
								<div className="mt-2 h-1 overflow-hidden rounded-full bg-ink-800">
									<i className="block h-full rounded-full bg-ember-500 transition-[width]" style={{ width: `${Math.min(100, Math.round((job.progress.done / job.progress.total) * 100))}%` }} />
								</div>
							)}
							{job.error && <p className="mt-1.5 text-xs text-rose-400">{humanError(job.error)}</p>}
							<div className="mt-2 flex items-center gap-1.5 empty:hidden">
								{(job.status === "queued" || job.status === "running") && (
									<Button variant="outline" className={small} onClick={() => act("pause", job.id)}>
										{t("pause")}
									</Button>
								)}
								{job.status === "paused" && (
									<Button variant={job.needsUser ? "accent" : "outline"} className={small} onClick={() => act("resume", job.id)}>
										{job.needsUser ? t("stNeedsYou") : t("resume")}
									</Button>
								)}
								{(job.status === "failed" || job.status === "cancelled") && (
									<Button variant="outline" className={small} onClick={() => act("retry", job.id)}>
										{t("retry")}
									</Button>
								)}
								{(job.status === "queued" || job.status === "running" || job.status === "paused") && (
									<Button variant="ghost" className={small} onClick={() => act("cancel", job.id)}>
										{t("cancelJob")}
									</Button>
								)}
							</div>
							</div>
						</div>
						);
					})}
				</div>
			)}
		</PaneLayout>
	);
}
