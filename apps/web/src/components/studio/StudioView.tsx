import clsx from "clsx";
import { BookOpen, Film, Image as ImageIcon, ListChecks, LoaderCircle, PenLine, Plus, Send } from "lucide-react";
import { type ComponentType, useEffect, useMemo, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { showContextMenu } from "../../lib/contextMenu.ts";
import { confirmDialog, promptDialog } from "../../lib/dialogs.ts";
import { toast, useStore } from "../../lib/store.ts";
import { useIsMobile } from "../../lib/viewport.ts";
import { Button, Dialog, Empty, Field, Input, Select } from "../ui.tsx";
import { type Section, type StudioJob, type WorkKind, type WorkMeta, studioApi, useStudioData, useStudioJobs } from "./api.ts";
import { S } from "./copy.ts";
import { BackContext } from "./layout.tsx";
import { JobsPane } from "./JobsPane.tsx";
import { SECTION_MODULES, type SectionModule } from "./sections.tsx";

const LAST_WS = "bambao.studio.workspace";
const LAST_WORK = "bambao.studio.work";

const SECTIONS: { id: Section; icon: ComponentType<{ className?: string }> }[] = [
	{ id: "novel", icon: BookOpen },
	{ id: "comic", icon: ImageIcon },
	{ id: "video", icon: Film },
	{ id: "publish", icon: Send },
	{ id: "tasks", icon: ListChecks },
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

	const workMenu = (w: WorkMeta, x: number, y: number) =>
		showContextMenu(x, y, [
			{
				label: t("rename"),
				run: () =>
					void (async () => {
						const title = await promptDialog(t("renamePrompt"), w.title);
						if (!title || !workspace) return;
						const r = await studioApi.rename(workspace, w.name, title);
						if (r) pickWork(r.work.name);
					})(),
			},
			{
				label: t("remove"),
				danger: true,
				run: () =>
					void (async () => {
						if (!workspace || !(await confirmDialog(t("removeConfirm", { name: w.title }), { danger: true }))) return;
						await studioApi.remove(workspace, w.name);
					})(),
			},
		]);

	const listPane = (
		<aside className={clsx("flex min-h-0 flex-col border-r hairline", isMobile ? "w-full" : "w-72 shrink-0")}>
			<div className="flex h-12 shrink-0 items-center justify-between border-b hairline px-4">
				<span className="flex min-w-0 items-baseline gap-1.5">
					<span className="text-sm font-semibold text-ink-100">{t("title")}</span>
					{works.length > 0 && <span className="text-xs text-ink-500">{works.length}</span>}
				</span>
				<button type="button" onClick={() => setCreating(true)} disabled={!workspace} title={t("newWork")} aria-label={t("newWork")} className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-40">
					<Plus className="size-4" />
				</button>
			</div>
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
				<p className="px-4 pt-3.5 pb-1.5 text-xs font-semibold text-ink-500">{t("works")}</p>
				<div className="space-y-0.5 px-2">
					{works.length === 0 && workspace && worksData && (
						<div className="px-2 py-4 text-center">
							<p className="text-sm text-ink-300">{t("noWorks")}</p>
							<p className="mt-1 text-xs text-ink-500">{t("noWorksHint")}</p>
							<Button variant="outline" className="mt-3" onClick={() => setCreating(true)}>
								<Plus className="size-3.5" />
								{t("newWork")}
							</Button>
						</div>
					)}
					{works.map((w) => (
						<button
							key={w.name}
							type="button"
							onClick={() => pickWork(w.name)}
							onContextMenu={(e) => {
								e.preventDefault();
								workMenu(w, e.clientX, e.clientY);
							}}
							className={clsx("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors max-md:min-h-14", w.name === work?.name ? "bg-[rgb(var(--hair)/0.08)]" : "hover:bg-[rgb(var(--hair)/0.05)]")}
						>
							<span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-ember-500/15 text-sm font-semibold text-ember-400" aria-hidden>
								{[...w.title][0] ?? "#"}
							</span>
							<span className="min-w-0 flex-1">
								<span className="block truncate text-sm text-ink-100">{w.title}</span>
								<span className="block truncate text-xs text-ink-500">{[w.genre, w.kinds.map((k) => t(k)).join(" + ")].filter(Boolean).join(" · ")}</span>
							</span>
						</button>
					))}
				</div>
				{work && (
					<>
						<p className="px-4 pt-3.5 pb-1.5 text-xs font-semibold text-ink-500">{t("sections")}</p>
						<div className="space-y-0.5 px-2">
							{SECTIONS.map(({ id, icon: Icon }) => (
								<button
									key={id}
									type="button"
									onClick={() => pickSection(id)}
									className={clsx("flex min-h-8 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm transition-colors max-md:min-h-11", section === id ? "bg-[rgb(var(--hair)/0.08)] text-ink-100" : "text-ink-300 hover:bg-[rgb(var(--hair)/0.05)]")}
								>
									<Icon className={clsx("size-4", section === id ? "text-ink-100" : "text-ink-400")} />
									<span className="flex-1 text-left">{t(id)}</span>
									{id === "tasks" && running > 0 && <LoaderCircle className="size-3 animate-spin text-ember-400" />}
								</button>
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
			<div className="relative flex h-full min-h-0">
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
