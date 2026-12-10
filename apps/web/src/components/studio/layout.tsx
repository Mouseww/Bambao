import clsx from "clsx";
import { ChevronDown, ChevronLeft, LoaderCircle, PanelRight } from "lucide-react";
import { type ReactNode, createContext, useContext, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { useIsMobile } from "../../lib/viewport.ts";
import { Badge, Collapse } from "../ui.tsx";
import type { StudioJob } from "./api.ts";
import { S } from "./copy.ts";

/** Lets a pane show the phone back button without every pane passing it down. */
export const BackContext = createContext<(() => void) | undefined>(undefined);

/**
 * The middle and right column of a studio section: a h-12 header (title, state, actions), the content, and the helper
 * panels on the right (320px). On phones the helper panels open as a bottom sheet instead.
 */
export function PaneLayout({ title, state, meta, actions, side, children }: { title: string; state?: ReactNode; meta?: ReactNode; actions?: ReactNode; side?: ReactNode; children: ReactNode }) {
	const t = useT(S);
	const isMobile = useIsMobile();
	const back = useContext(BackContext);
	const [sideOpen, setSideOpen] = useState(true);
	const [sheet, setSheet] = useState(false);
	return (
		<>
			<section className="flex min-w-0 flex-1 flex-col">
				<header className="flex h-12 shrink-0 items-center gap-2 border-b hairline px-4 max-md:px-2">
					{isMobile && back && (
						<button type="button" onClick={back} aria-label={t("back")} className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100 max-md:p-3">
							<ChevronLeft className="size-4" />
						</button>
					)}
					<div className="flex min-w-0 flex-1 items-center gap-2">
						<span className="truncate text-sm font-semibold text-ink-100">{title}</span>
						{state}
						{meta && <span className="truncate text-xs text-ink-500 max-md:hidden">{meta}</span>}
					</div>
					{side && !isMobile && (
						<button type="button" onClick={() => setSideOpen((v) => !v)} aria-label={t("sidePanel")} aria-pressed={sideOpen} className={clsx("rounded-md p-1.5 hover:bg-ink-800 hover:text-ink-100", sideOpen ? "text-ink-200" : "text-ink-500")}>
							<PanelRight className="size-4" />
						</button>
					)}
					{side && isMobile && (
						<button type="button" onClick={() => setSheet(true)} className="rounded-[10px] px-3 py-1.5 text-sm text-ink-300 hover:bg-ink-800 max-md:min-h-11">
							{t("aux")}
						</button>
					)}
					{actions}
				</header>
				<div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
			</section>
			{side && !isMobile && sideOpen && <aside className="w-80 shrink-0 overflow-y-auto border-l hairline">{side}</aside>}
			{side && isMobile && sheet && (
				<div className="fixed inset-0 z-30 animate-backdrop bg-ink-950/60 backdrop-blur-sm" onClick={() => setSheet(false)}>
					<div className="absolute inset-x-0 bottom-0 max-h-[72vh] animate-sheet-up overflow-y-auto rounded-t-2xl border border-b-0 hairline bg-pop" onClick={(e) => e.stopPropagation()}>
						<div className="mx-auto mt-2 h-1 w-9 rounded-full bg-ink-600" />
						{side}
					</div>
				</div>
			)}
		</>
	);
}

/** One collapsible helper panel in the right column. */
export function SidePanel({ title, badge, defaultOpen = true, children }: { title: string; badge?: ReactNode; defaultOpen?: boolean; children: ReactNode }) {
	const [open, setOpen] = useState(defaultOpen);
	return (
		<div className="border-b hairline">
			<button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-semibold text-ink-200">
				{title}
				{badge}
				<ChevronDown className={clsx("ml-auto size-4 text-ink-500 transition-transform", open && "rotate-180")} />
			</button>
			<Collapse open={open}>
				<div className="px-4 pb-4">{children}</div>
			</Collapse>
		</div>
	);
}

/** The status label of a job, using only Badge's existing tones. */
export function JobBadge({ job }: { job: Pick<StudioJob, "status" | "needsUser"> }) {
	const t = useT(S);
	if (job.status === "running")
		return (
			<Badge tone="ember">
				<LoaderCircle className="mr-1 size-3 animate-spin" />
				{t("stRunning")}
			</Badge>
		);
	if (job.status === "paused" && job.needsUser) return <Badge tone="ember">{t("stNeedsYou")}</Badge>;
	if (job.status === "done") return <Badge tone="moss">{t("stDone")}</Badge>;
	if (job.status === "failed") return <Badge tone="rose">{t("stFailed")}</Badge>;
	if (job.status === "paused") return <Badge>{t("stPaused")}</Badge>;
	if (job.status === "cancelled") return <Badge>{t("stCancelled")}</Badge>;
	return <Badge>{t("stQueued")}</Badge>;
}
