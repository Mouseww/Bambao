import clsx from "clsx";
import { ChevronDown, ChevronLeft, LoaderCircle, PanelRight } from "lucide-react";
import { type ReactNode, createContext, useContext, useEffect, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { useIsMobile } from "../../lib/viewport.ts";
import { Badge, Collapse } from "../ui.tsx";
import type { StudioJob } from "./api.ts";
import { S } from "./copy.ts";
import { setStudioPage } from "./crumbs.ts";

/** Lets a pane show the phone back button without every pane passing it down. */
export const BackContext = createContext<(() => void) | undefined>(undefined);

export type Accent = "daiqing" | "tenghuang" | "dian" | "zhusha";

/** One tab of the right column. `count` is shown as a small pill; `tone` rose marks something that needs attention. */
export interface SideTab {
	id: string;
	label: string;
	count?: number;
	tone?: "rose" | "mute";
	node: ReactNode;
}

/** The tab strip of a side column (also used inside the phone sheet). */
function SideTabs({ tabs, accent }: { tabs: SideTab[]; accent?: Accent }) {
	const [active, setActive] = useState(tabs[0]?.id);
	const current = tabs.find((x) => x.id === active) ?? tabs[0];
	if (!current) return null;
	return (
		<div data-accent={accent} className="flex min-h-0 flex-1 flex-col">
			<div role="tablist" className="flex shrink-0 gap-0.5 overflow-x-auto border-b hairline px-3 pt-2.5">
				{tabs.map((x) => {
					const on = x.id === current.id;
					return (
						<button
							key={x.id}
							type="button"
							role="tab"
							aria-selected={on}
							onClick={() => setActive(x.id)}
							style={on && accent ? { color: "var(--acc)" } : undefined}
							className={clsx("-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 py-2 text-sm transition-colors", on ? "border-current font-semibold text-ink-100" : "border-transparent text-ink-500 hover:text-ink-200")}
						>
							{x.label}
							{x.count ? <span className={clsx("rounded-full px-1.5 text-xs leading-[18px] font-normal", x.tone === "rose" ? "bg-rose-400/15 text-rose-400" : "bg-[rgb(var(--hair)/0.08)] text-ink-300")}>{x.count}</span> : null}
						</button>
					);
				})}
			</div>
			<div key={current.id} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
				{current.node}
			</div>
		</div>
	);
}

/**
 * The middle and right column of a studio section: a header (title, state, actions), the content on the desk, and the helper
 * column on the right (320px). Give `sideTabs` for the tabbed column; `side` (stacked collapsible panels) still works.
 * On phones the helper column opens as a bottom sheet instead.
 */
export function PaneLayout({
	title,
	state,
	meta,
	actions,
	side,
	sideTabs,
	accent,
	desk = true,
	children,
}: {
	title: ReactNode;
	state?: ReactNode;
	meta?: ReactNode;
	actions?: ReactNode;
	side?: ReactNode;
	sideTabs?: SideTab[];
	accent?: Accent;
	/** The content sits on the grey-green desk (default). Turn off for a plain white page. */
	desk?: boolean;
	children: ReactNode;
}) {
	const t = useT(S);
	const isMobile = useIsMobile();
	const back = useContext(BackContext);
	const [sideOpen, setSideOpen] = useState(true);
	const [sheet, setSheet] = useState(false);
	const hasSide = Boolean(side) || Boolean(sideTabs?.length);
	// The title bar's breadcrumb ends with this page's title.
	const pageTitle = typeof title === "string" ? title : "";
	useEffect(() => {
		setStudioPage(pageTitle);
		return () => setStudioPage("");
	}, [pageTitle]);
	const sideNode = sideTabs?.length ? <SideTabs tabs={sideTabs} accent={accent} /> : side;
	return (
		<>
			<section data-accent={accent} className="flex min-w-0 flex-1 flex-col">
				<header className="flex h-[52px] shrink-0 items-center gap-2.5 border-b hairline px-6 max-md:px-2">
					{isMobile && back && (
						<button type="button" onClick={back} aria-label={t("back")} className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100 max-md:p-3">
							<ChevronLeft className="size-4" />
						</button>
					)}
					<div className="flex min-w-0 flex-1 items-center gap-2.5">
						<span className="truncate text-sm font-semibold text-ink-100">{title}</span>
						{state}
						{meta && <span className="truncate text-xs text-ink-500 max-md:hidden">{meta}</span>}
					</div>
					{actions}
					{hasSide && !isMobile && (
						<button type="button" onClick={() => setSideOpen((v) => !v)} aria-label={t("sidePanel")} aria-pressed={sideOpen} className={clsx("rounded-md p-1.5 hover:bg-ink-800 hover:text-ink-100", sideOpen ? "text-ink-200" : "text-ink-500")}>
							<PanelRight className="size-4" />
						</button>
					)}
					{hasSide && isMobile && (
						<button type="button" onClick={() => setSheet(true)} className="rounded-[10px] px-3 py-1.5 text-sm text-ink-300 hover:bg-ink-800 max-md:min-h-11">
							{t("aux")}
						</button>
					)}
				</header>
				<div className={clsx("@container min-h-0 flex-1 overflow-y-auto", desk && "studio-desk")}>{children}</div>
			</section>
			{hasSide && !isMobile && sideOpen && <aside className="flex w-80 shrink-0 flex-col overflow-y-auto border-l hairline">{sideNode}</aside>}
			{hasSide && isMobile && sheet && (
				<div className="fixed inset-0 z-30 animate-backdrop bg-ink-950/60 backdrop-blur-sm" onClick={() => setSheet(false)}>
					<div className="studio absolute inset-x-0 bottom-0 flex max-h-[72vh] animate-sheet-up flex-col overflow-y-auto rounded-t-2xl border border-b-0 hairline bg-pop" onClick={(e) => e.stopPropagation()}>
						<div className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-ink-600" />
						{sideNode}
					</div>
				</div>
			)}
		</>
	);
}

/** One collapsible helper panel (used inside a side tab, or in the old stacked column). */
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
