import clsx from "clsx";
import { ListChecks } from "lucide-react";
import { useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { Button, Empty, Select } from "../ui.tsx";
import { Field } from "../ui.tsx";
import { type StudioJob, studioApi } from "./api.ts";
import { S } from "./copy.ts";
import { JobBadge, PaneLayout, SidePanel } from "./layout.tsx";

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

	const side = (
		<SidePanel title={t("filterAll")}>
			<Field label={t("tasks")}>
				<Select value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
					<option value="all">{t("filterAll")}</option>
					<option value="running">{t("filterRunning")}</option>
					<option value="needsYou">{t("filterNeedsYou")}</option>
					<option value="failed">{t("filterFailed")}</option>
				</Select>
			</Field>
		</SidePanel>
	);

	return (
		<PaneLayout title={t("tasks")} meta={running > 0 ? t("jobsRunning", { n: running }) : undefined} side={side}>
			{shown.length === 0 ? (
				<Empty icon={<ListChecks className="size-5" />} title={t("noJobs")}>
					<p className="max-w-xs text-xs text-ink-500">{t("noJobsHint")}</p>
				</Empty>
			) : (
				<div className="mx-auto max-w-3xl space-y-2 p-4">
					{shown.map((j) => (
						<div key={j.id} className="rounded-xl border hairline bg-ink-900 p-3">
							<div className="flex items-center gap-2">
								<span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-100">{j.title}</span>
								<JobBadge job={j} />
							</div>
							<p className="mt-0.5 truncate text-xs text-ink-500">
								{j.work} · {j.kind}
								{j.progress?.note ? ` · ${j.progress.note}` : ""}
							</p>
							{j.progress && j.progress.total > 0 && (
								<div className="mt-2 h-1 overflow-hidden rounded-full bg-ink-800">
									<i className="block h-full rounded-full bg-ember-500 transition-[width]" style={{ width: `${Math.min(100, Math.round((j.progress.done / j.progress.total) * 100))}%` }} />
								</div>
							)}
							{j.error && <p className="mt-1.5 text-xs text-rose-400">{j.error}</p>}
							<div className={clsx("mt-2 flex items-center gap-1.5", !(j.status === "queued" || j.status === "running" || j.status === "paused" || j.status === "failed" || j.status === "cancelled") && "hidden")}>
								{(j.status === "queued" || j.status === "running") && (
									<Button variant="outline" className={small} onClick={() => act("pause", j.id)}>
										{t("pause")}
									</Button>
								)}
								{j.status === "paused" && (
									<Button variant={j.needsUser ? "accent" : "outline"} className={small} onClick={() => act("resume", j.id)}>
										{j.needsUser ? t("stNeedsYou") : t("resume")}
									</Button>
								)}
								{(j.status === "failed" || j.status === "cancelled") && (
									<Button variant="outline" className={small} onClick={() => act("retry", j.id)}>
										{t("retry")}
									</Button>
								)}
								{(j.status === "queued" || j.status === "running" || j.status === "paused") && (
									<Button variant="ghost" className={small} onClick={() => act("cancel", j.id)}>
										{t("cancelJob")}
									</Button>
								)}
							</div>
						</div>
					))}
				</div>
			)}
		</PaneLayout>
	);
}
