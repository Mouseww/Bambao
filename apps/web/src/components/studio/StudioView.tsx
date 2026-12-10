import clsx from "clsx";
import { ChevronDown, LoaderCircle, PenLine, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { showContextMenu } from "../../lib/contextMenu.ts";
import { confirmDialog, promptDialog } from "../../lib/dialogs.ts";
import { toast, useStore } from "../../lib/store.ts";
import { useIsMobile } from "../../lib/viewport.ts";
import { Button, Dialog, Empty, Field, Input, Select } from "../ui.tsx";
import { type Section, type StudioJob, type WorkKind, type WorkMeta, studioApi, useStudioData, useStudioJobs } from "./api.ts";
import { S } from "./copy.ts";
import { BackContext } from "./layout.tsx";
import { setStudioCrumbs } from "./crumbs.ts";
import { WorkCover } from "./WorkCover.tsx";
import { JobsPane } from "./JobsPane.tsx";
import { SECTION_MODULES, type SectionModule } from "./sections.tsx";

const LAST_WS = "bambao.studio.workspace";
const LAST_WORK = "bambao.studio.work";

/** Each section has a colour and a character that carry through its pages: 文 teal, 画 ochre, 影 indigo, 发 vermilion. */
const SECTIONS: { id: Section; mark: string; tone: string; kind?: WorkKind }[] = [
	{ id: "novel", mark: "文", tone: "text-[var(--daiqing)] bg-[color-mix(in_srgb,var(--daiqing)_14%,transparent)]", kind: "novel" },
	{ id: "comic", mark: "画", tone: "text-[var(--tenghuang)] bg-[color-mix(in_srgb,var(--tenghuang)_16%,transparent)]", kind: "comic" },
	{ id: "video", mark: "影", tone: "text-[var(--dian)] bg-[color-mix(in_srgb,var(--dian)_14%,transparent)]", kind: "video" },
	{ id: "publish", mark: "发", tone: "text-[var(--zhusha)] bg-[color-mix(in_srgb,var(--zhusha)_12%,transparent)]" },
	{ id: "tasks", mark: "✓", tone: "text-ink-300 bg-[rgb(var(--hair)/0.08)] font-sans !text-xs" },
];

/** The creation page: works and sections on the left, the open section in the middle, helper panels on the right. */
export function StudioView() {
	const t = useT(S);
	const isMobile = useIsMobile();
	const workspaces = useStore((s) => s.workspaces);
	const [wsId, setWsId] = useState(() => localStorage.getItem(LAST_WS) ?? "");
	const ws = workspaces.find((w) => w.id === wsId) ?? workspaces[0];
	const workspace = ws?.path;
	const jobs = useStudioJobs(workspace);
	const { data: worksData, reload } = useStudioData(() => (workspace ? studioApi.works(workspace) : Promise.resolve(undefined)), [workspace]);
	const works = worksData?.works ?? [];
	const [workName, setWorkName] = useState(() => localStorage.getItem(LAST_WORK) ?? "");
	const work = works.find((w) => w.name === workName) ?? (isMobile ? undefined : works[0]);
	const [section, setSection] = useState<Section>("novel");
	const [item, setItem] = useState<string | null>(null);
	// Phones: the list first, then the opened section. `detail` is true once something was picked.
	const [detail, setDetail] = useState(false);
	const [creating, setCreating] = useState(false);

	useEffect(() => setItem(null), [work?.name, section]);
		useEffect(() => {
			setStudioCrumbs(work ? { work: work.title, section: t(section) } : undefined);
			return () => setStudioCrumbs(undefined);
		}, [work?.title, section, t]);

	const pickWork = (name: string) => {
		setWorkName(name);
		localStorage.setItem(LAST_WORK, name);
	};
	const pickSection = (s: Section) => {
		setSection(s);
		if (s === "tasks" || !SECTION_MODULES[s]?.SubList) setDetail(true);
	};
	const running = jobs.filter((j) => j.status === "running").length;
	const mod: SectionModule | undefined = section === "tasks" ? undefined : SECTION_MODULES[section];

	const workMenuAction = (w: WorkMeta, what: "rename" | "remove") =>
		void (async () => {
			if (!workspace) return;
			if (what === "rename") {
				const title = await promptDialog(t("renamePrompt"), w.title);
				if (!title) return;
				const r = await studioApi.rename(workspace, w.name, title);
				if (r) pickWork(r.work.name);
			} else if (await confirmDialog(t("removeConfirm", { name: w.title }), { danger: true })) {
				await studioApi.remove(workspace, w.name);
			}
		})();

	const failed = jobs.filter((j) => j.status === "failed").length;
	const openSwitcher = (e: React.MouseEvent<HTMLElement>) => {
		const r = e.currentTarget.getBoundingClientRect();
		showContextMenu(r.left, r.bottom + 4, [
			...works.map((w) => ({ label: `${w.name === work?.name ? "✓ " : "　"}${w.title}`, run: () => pickWork(w.name) })),
			{ label: `＋ ${t("newWork")}`, run: () => setCreating(true) },
			...(work ? [{ label: t("rename"), run: () => workMenuAction(work, "rename") }, { label: t("remove"), danger: true, run: () => workMenuAction(work, "remove") }] : []),
		]);
	};
	const rowClass = (on: boolean) => clsx("mx-2 flex h-[34px] items-center gap-2.5 rounded-[10px] px-2.5 text-sm transition-colors max-md:min-h-11", on ? "bg-[rgb(var(--hair)/0.08)] text-ink-100" : "text-ink-300 hover:bg-[rgb(var(--hair)/0.05)]");

	const listPane = (
		<aside className={clsx("flex min-h-0 flex-col border-r hairline", isMobile ? "w-full" : "w-[260px] shrink-0")}>
			<div className="min-h-0 flex-1 overflow-y-auto pb-3">
				{workspaces.length > 1 && (
					<div className="px-3 pt-3">
						<Select
							value={ws?.id ?? ""}
							aria-label={t("workspace")}
							onChange={(e) => {
								setWsId(e.target.value);
								localStorage.setItem(LAST_WS, e.target.value);
							}}
						>
							{workspaces.map((w) => (
								<option key={w.id} value={w.id}>
									{w.name}
								</option>
							))}
						</Select>
					</div>
				)}
				{work ? (
					<button type="button" onClick={openSwitcher} className="mx-2.5 mt-3 mb-1.5 flex w-[calc(100%-1.25rem)] items-center gap-3 rounded-xl p-2 text-left hover:bg-[rgb(var(--hair)/0.05)]" aria-label={t("works")}>
						<WorkCover name={work.name} title={work.title} />
						<span className="min-w-0 flex-1">
							<span className="serif block truncate text-[15px] font-semibold text-ink-100">{work.title}</span>
							<span className="mt-0.5 block truncate text-xs text-ink-500">{[work.genre, work.kinds.map((k) => t(k)).join(" ")].filter(Boolean).join(", ")}</span>
						</span>
						<ChevronDown className="size-3.5 shrink-0 text-ink-500" />
					</button>
				) : (
					<div className="flex items-center justify-between px-4 pt-4 pb-2">
						<span className="text-xs font-semibold text-ink-500">{t("works")}</span>
						<button type="button" onClick={() => setCreating(true)} disabled={!workspace} title={t("newWork")} aria-label={t("newWork")} className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-40">
							<Plus className="size-4" />
						</button>
					</div>
				)}
				{!work && works.length === 0 && workspace && worksData && (
					<div className="px-4 py-4 text-center">
						<p className="text-sm text-ink-300">{t("noWorks")}</p>
						<p className="mt-1 text-xs text-ink-500">{t("noWorksHint")}</p>
						<Button variant="outline" className="mt-3" onClick={() => setCreating(true)}>
							<Plus className="size-3.5" />
							{t("newWork")}
						</Button>
					</div>
				)}
				{!work && works.map((w) => (
					<button key={w.name} type="button" onClick={() => pickWork(w.name)} className={clsx(rowClass(false), "w-[calc(100%-1rem)] gap-3")}>
						<WorkCover name={w.name} title={w.title} />
						<span className="serif min-w-0 flex-1 truncate text-left">{w.title}</span>
					</button>
				))}
				{work && (
					<>
						<div className="mt-1.5 space-y-0.5">
							{SECTIONS.filter((x) => !x.kind || work.kinds.includes(x.kind)).map(({ id, mark, tone }, i, all) => (
								<div key={id}>
									{id === "publish" && <div className="mx-[18px] my-2 h-px bg-[rgb(var(--hair)/0.08)]" />}
									<button type="button" onClick={() => pickSection(id)} className={clsx(rowClass(section === id), "w-[calc(100%-1rem)]")} data-section={all.length ? id : undefined}>
										<span className={clsx("tile", tone)} aria-hidden>
											{mark}
										</span>
										<span className="flex-1 text-left">{t(id)}</span>
										{id === "tasks" && running > 0 && <LoaderCircle className="size-3 animate-spin text-ember-400" />}
										{id === "tasks" && failed > 0 && <span className="rounded-full bg-rose-400/15 px-1.5 text-xs leading-[18px] text-rose-400">{t("failedN", { n: failed })}</span>}
									</button>
								</div>
							))}
						</div>
						{workspace && mod?.SubList && <mod.SubList workspace={workspace} work={work.name} item={item} onPick={(id) => (setItem(id), setDetail(true))} jobs={jobs} />}
					</>
				)}
			</div>
		</aside>
	);

	const main = !workspace ? (
		<div className="grid flex-1 place-items-center">
			<Empty icon={<PenLine className="size-5" />} title={t("noWorkspace")} />
		</div>
	) : !work ? (
		<div className="grid flex-1 place-items-center">
			<Empty icon={<PenLine className="size-5" />} title={t("pickWork")}>
				<Button variant="outline" className="mt-1" onClick={() => setCreating(true)}>
					<Plus className="size-3.5" />
					{t("newWork")}
				</Button>
			</Empty>
		</div>
	) : section === "tasks" ? (
		<JobsPane workspace={workspace} jobs={jobs} work={work.name} />
	) : mod ? (
		<mod.Pane workspace={workspace} work={work} item={item} jobs={jobs} />
	) : (
		<div className="grid flex-1 place-items-center">
			<Empty icon={<PenLine className="size-5" />} title={t("comingSoon")} />
		</div>
	);

	const back = isMobile ? () => setDetail(false) : undefined;

	return (
		<BackContext.Provider value={back}>
			<div className="studio relative flex h-full min-h-0">
				{isMobile ? detail && work ? <div className="flex min-w-0 flex-1">{main}</div> : listPane : (
					<>
						{listPane}
						<div className="flex min-w-0 flex-1">{main}</div>
					</>
				)}
				{creating && workspace && (
					<NewWork
						onClose={() => setCreating(false)}
						onCreate={async (input) => {
							const r = await studioApi.create(workspace, input);
							if (!r) return;
							setCreating(false);
							toast(t("created"));
							pickWork(r.work.name);
						}}
					/>
				)}
			</div>
		</BackContext.Provider>
	);
}

function NewWork({ onClose, onCreate }: { onClose: () => void; onCreate: (input: { title: string; genre: string; kinds: WorkKind[] }) => Promise<void> }) {
	const t = useT(S);
	const [title, setTitle] = useState("");
	const [genre, setGenre] = useState("");
	const [kinds, setKinds] = useState<WorkKind[]>(["novel"]);
	const [busy, setBusy] = useState(false);
	const toggle = (k: WorkKind) => setKinds((cur) => (cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k]));
	const valid = useMemo(() => title.trim().length > 0 && kinds.length > 0, [title, kinds]);
	return (
		<Dialog title={t("newWork")} onClose={onClose}>
			<div className="space-y-3">
				<Field label={t("workTitle")}>
					<Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} />
				</Field>
				<Field label={t("workGenre")} hint={t("workGenreHint")}>
					<Input value={genre} onChange={(e) => setGenre(e.target.value)} maxLength={40} />
				</Field>
				<div>
					<span className="mb-1.5 block text-xs font-semibold text-ink-300">{t("workKinds")}</span>
					<div className="flex gap-2">
						{(["novel", "comic", "video"] as WorkKind[]).map((k) => (
							<Button key={k} variant={kinds.includes(k) ? "accent" : "outline"} onClick={() => toggle(k)}>
								{t(k)}
							</Button>
						))}
					</div>
				</div>
				<div className="flex justify-end gap-2 pt-1">
					<Button variant="ghost" onClick={onClose}>
						{t("cancel")}
					</Button>
					<Button
						variant="accent"
						disabled={!valid || busy}
						onClick={async () => {
							setBusy(true);
							try {
								await onCreate({ title: title.trim(), genre: genre.trim(), kinds });
							} finally {
								setBusy(false);
							}
						}}
					>
						{t("create")}
					</Button>
				</div>
			</div>
		</Dialog>
	);
}
