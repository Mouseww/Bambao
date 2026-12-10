import clsx from "clsx";
import { ArrowDown, ArrowUp, Image as ImageIcon, LoaderCircle, Lock, LockOpen, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { confirmDialog } from "../../lib/dialogs.ts";
import { onPluginChange, pluginCall, toast } from "../../lib/store.ts";
import { Badge, Button, Dialog, Empty, Field, Input, Select, Textarea } from "../ui.tsx";
import type { StudioJob } from "./api.ts";
import { type Comic, type ComicCharacter, type ComicPage, type Panel, SHOTS, comicApi } from "./comicApi.ts";
import { C } from "./comicCopy.ts";
import { type PageSvg, download, longImage, pagesToPdf, pagesToZip, pagesToPngs } from "./comicRaster.ts";
import { PaneLayout, type SideTab } from "./layout.tsx";
import { Face, PersonChip } from "./people.tsx";
import { type ChapterMeta, novelApi } from "./novelApi.ts";
import type { PaneProps, SubListProps } from "./sections.tsx";

const small = "px-2.5 py-0.5 text-xs";

/** The comic and what presets exist; refetched on plugin changes and when a comic job ends. */
function useComic(workspace: string, work: string, jobs: StudioJob[]) {
	const [comic, setComic] = useState<Comic | undefined>();
	const [presets, setPresets] = useState<Record<string, string>>({});
	const seq = useRef(0);
	const reload = useCallback(() => {
		const mine = ++seq.current;
		void comicApi.get(workspace, work).then((r) => {
			if (!r || mine !== seq.current) return;
			setComic(r.comic);
			setPresets(r.presets);
		});
	}, [workspace, work]);
	useEffect(() => {
		setComic(undefined);
		reload();
		return onPluginChange("studio", reload);
	}, [reload]);
	const finished = useMemo(
		() =>
			jobs
				.filter((j) => j.work === work && j.kind.startsWith("comic.") && (j.status === "done" || j.status === "failed"))
				.map((j) => `${j.id}:${j.status}`)
				.join(","),
		[jobs, work],
	);
	useEffect(() => {
		if (finished) reload();
	}, [finished, reload]);
	return { comic, presets, reload, setComic };
}

const panelJobs = (jobs: StudioJob[], work: string, panelId?: string) =>
	jobs.filter((j) => j.work === work && j.kind === "comic.panel" && (j.status === "running" || j.status === "queued") && (!panelId || (j.input as { panelId?: string }).panelId === panelId));

const imageCache = new Map<string, string>();

/** A picture from the work folder as a data URL. */
function useImage(workspace: string, work: string, path: string | undefined): string | undefined {
	const key = path ? `${workspace}|${work}|${path}` : "";
	const [src, setSrc] = useState<string | undefined>(key ? imageCache.get(key) : undefined);
	useEffect(() => {
		if (!path) return setSrc(undefined);
		const hit = imageCache.get(key);
		if (hit) return setSrc(hit);
		let dead = false;
		void comicApi.image(workspace, work, path).then((r) => {
			if (!r || dead) return;
			const url = `data:${r.mimeType};base64,${r.data}`;
			imageCache.set(key, url);
			setSrc(url);
		});
		return () => {
			dead = true;
		};
	}, [workspace, work, path, key]);
	return src;
}

function pageState(page: ComicPage, jobs: StudioJob[], work: string): "running" | "failed" | "done" | "empty" {
	if (page.panels.some((p) => panelJobs(jobs, work, p.id).length)) return "running";
	if (page.panels.some((p) => p.status === "failed")) return "failed";
	if (page.panels.length && page.panels.every((p) => p.status === "done")) return "done";
	return "empty";
}

function StateBadge({ state }: { state: ReturnType<typeof pageState> }) {
	const t = useT(C);
	if (state === "running")
		return (
			<Badge tone="ember">
				<LoaderCircle className="mr-1 size-3 animate-spin" />
				{t("stRunning")}
			</Badge>
		);
	return state === "failed" ? <Badge tone="rose">{t("stFailed")}</Badge> : state === "done" ? <Badge tone="moss">{t("stDone")}</Badge> : <Badge>{t("stEmpty")}</Badge>;
}

/** A thumbnail of how a page is cut up: one frame per panel, laid out the way a storyboard usually is. */
function MiniPage({ n }: { n: number }) {
	const frames: [number, number, number, number][] =
		n <= 1 ? [[2, 2, 26, 36]] : n === 2 ? [[2, 2, 26, 17], [2, 21, 26, 17]] : n === 3 ? [[2, 2, 26, 17], [2, 21, 12, 17], [16, 21, 12, 17]] : [[2, 2, 12, 17], [16, 2, 12, 17], [2, 21, 12, 17], [16, 21, 12, 17]];
	return (
		<svg width="30" height="40" viewBox="0 0 30 40" className="shrink-0 rounded-[2px] border border-ink-700 bg-white" aria-hidden>
			{frames.map(([x, y, w, h], i) => (
				<rect key={i} x={x} y={y} width={w} height={h} fill="none" stroke="#222" strokeWidth="1.4" />
			))}
		</svg>
	);
}

/** Left column under "Comic": the pages. */
export function ComicSubList({ workspace, work, item, onPick, jobs }: SubListProps) {
	const t = useT(C);
	const { comic, reload } = useComic(workspace, work, jobs);
	const row = (on: boolean) => clsx("mx-2 flex min-h-[52px] w-[calc(100%-1rem)] items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-left text-sm transition-colors max-md:min-h-14", on ? "bg-[rgb(var(--hair)/0.08)] text-ink-100" : "text-ink-300 hover:bg-[rgb(var(--hair)/0.05)]");
	const current = item ?? comic?.pages[0]?.id;
	return (
		<>
			<div className="flex items-center px-4 pt-3.5 pb-1.5">
				<p className="flex-1 text-xs font-semibold text-ink-500">{t("pages")}</p>
				<button
					type="button"
					title={t("newPage")}
					aria-label={t("newPage")}
					onClick={async () => {
						const r = await comicApi.page(workspace, work, "add");
						if (r) {
							reload();
							onPick(r.comic.pages.at(-1)!.id);
						}
					}}
					className="rounded-md p-1 text-ink-400 hover:bg-ink-800 hover:text-ink-100"
				>
					<Plus className="size-3.5" />
				</button>
			</div>
			<div className="space-y-0.5 px-2">
				{comic?.pages.map((p) => (
					<button key={p.id} type="button" onClick={() => onPick(p.id)} className={row(p.id === current)}>
						<span className="min-w-0 flex-1 truncate">{p.title ? `${t("pageN", { n: p.number })} · ${p.title}` : t("pageN", { n: p.number })}</span>
						<StateBadge state={pageState(p, jobs, work)} />
					</button>
				))}
			</div>
		</>
	);
}

function PanelPicture({ workspace, work, path, n, caption, children }: { workspace: string; work: string; path?: string; n: number; caption?: string; children?: React.ReactNode }) {
	const src = useImage(workspace, work, path);
	return (
		<div className="manga aspect-[4/3] w-full">
			<span className="manga-no">{n}</span>
			{src ? <img src={src} alt="" className="size-full object-cover" /> : children}
			{caption && <span className="serif absolute bottom-2 left-2 max-w-[85%] border-[1.5px] border-[#222] bg-white px-2 py-0.5 text-xs text-[#222]">{caption}</span>}
		</div>
	);
}

function PanelCard({ n, panel, page, comic, workspace, work, jobs, onChange }: { n: number; panel: Panel; page: ComicPage; comic: Comic; workspace: string; work: string; jobs: StudioJob[]; onChange: (c: Comic) => void }) {
	const t = useT(C);
	const [scene, setScene] = useState(panel.scene);
	const [caption, setCaption] = useState(panel.caption ?? "");
	useEffect(() => setScene(panel.scene), [panel.scene]);
	useEffect(() => setCaption(panel.caption ?? ""), [panel.caption]);
	const running = panelJobs(jobs, work, panel.id).length > 0;
	const edit = async (patch: Record<string, unknown>) => {
		const r = await comicApi.panel(workspace, work, page.id, "edit", panel.id, patch);
		if (r) onChange(r.comic);
	};
	const act = async (action: "delete" | "move", patch: Record<string, unknown> = {}) => {
		const r = await comicApi.panel(workspace, work, page.id, action, panel.id, patch);
		if (r) onChange(r.comic);
	};
	return (
		<div className="studio-card group p-4">
			<div className="mb-2.5 flex items-center gap-2">
				<span className="text-sm font-semibold text-ink-100">{t("panelN", { n })}</span>
				{running ? (
					<Badge tone="ember">
						<LoaderCircle className="mr-1 size-3 animate-spin" />
						{t("stRunning")}
					</Badge>
				) : panel.status === "failed" ? (
					<Badge tone="rose">{t("stFailed")}</Badge>
				) : panel.status === "done" ? (
					<Badge tone="moss">{t("stDone")}</Badge>
				) : (
					<Badge>{t("stEmpty")}</Badge>
				)}
				<span className="hover-reveal ml-auto flex gap-0.5">
					<Button variant="ghost" className={small} aria-label={t("up")} disabled={n === 1} onClick={() => void act("move", { to: n - 2 })}>
						<ArrowUp className="size-3.5" />
					</Button>
					<Button variant="ghost" className={small} aria-label={t("down")} disabled={n === page.panels.length} onClick={() => void act("move", { to: n })}>
						<ArrowDown className="size-3.5" />
					</Button>
					<Button variant="danger" className={small} aria-label={t("remove")} onClick={() => void act("delete")}>
						<Trash2 className="size-3.5" />
					</Button>
				</span>
			</div>
			<div className="grid gap-4 @3xl:grid-cols-[14.5rem_1fr]">
				<div className="space-y-2">
					<PanelPicture workspace={workspace} work={work} path={panel.imagePath} n={n} caption={panel.caption}>
						<Button
							variant="outline"
							className={clsx(small, "bg-white !text-[#222]")}
							disabled={running}
							onClick={async () => {
								const r = await comicApi.run(workspace, work, "comic.panel", { panelId: panel.id });
								if (r) toast(t("started", { title: t("panelN", { n }) }));
							}}
						>
							{running && <LoaderCircle className="size-3.5 animate-spin" />}
							{t("draw")}
						</Button>
					</PanelPicture>
					{panel.imagePath && (
						<Button
							variant="outline"
							className={small}
							disabled={running}
							onClick={async () => {
								const r = await comicApi.run(workspace, work, "comic.panel", { panelId: panel.id });
								if (r) toast(t("started", { title: t("panelN", { n }) }));
							}}
						>
							{running && <LoaderCircle className="size-3.5 animate-spin" />}
							{t("redraw")}
						</Button>
					)}
				</div>
				<div className="space-y-2.5">
					<div className="grid grid-cols-[6rem_1fr] gap-2.5">
						<Field label={t("shot")}>
							<Select value={panel.shot} onChange={(e) => void edit({ shot: e.target.value })}>
								{[...new Set([...SHOTS, panel.shot])].map((s) => (
									<option key={s}>{s}</option>
								))}
							</Select>
						</Field>
						<Field label={t("caption")}>
							<Input value={caption} onChange={(e) => setCaption(e.target.value)} onBlur={() => caption !== (panel.caption ?? "") && void edit({ caption })} />
						</Field>
					</div>
					<Field label={t("scene")} hint={t("sceneHint")}>
						<Textarea rows={2} value={scene} onChange={(e) => setScene(e.target.value)} onBlur={() => scene !== panel.scene && void edit({ scene })} />
					</Field>
					<div>
						<span className="mb-1 block text-xs font-semibold text-ink-300">{t("who")}</span>
						<div className="flex flex-wrap gap-1.5">
							{comic.characters.map((c) => {
								const on = panel.characters.includes(c.id);
								return (
									<Button key={c.id} variant={on ? "accent" : "outline"} className={small} onClick={() => void edit({ characters: on ? panel.characters.filter((x) => x !== c.id) : [...panel.characters, c.id] })}>
										{c.name}
									</Button>
								);
							})}
						</div>
					</div>
					<div>
						<span className="mb-1 block text-xs font-semibold text-ink-300">{t("dialogue")}</span>
						<div className="space-y-1.5">
							{panel.dialogue.map((d, i) => (
								<DialogueRow key={`${i}:${d.speaker}:${d.text}`} line={d} comic={comic} onSave={(line) => void edit({ dialogue: panel.dialogue.map((x, k) => (k === i ? line : x)) })} onRemove={() => void edit({ dialogue: panel.dialogue.filter((_, k) => k !== i) })} />
							))}
							<Button variant="ghost" className={small} onClick={() => void edit({ dialogue: [...panel.dialogue, { speaker: comic.characters.find((c) => panel.characters.includes(c.id))?.name, text: "…" }] })}>
								<Plus className="size-3.5" />
								{t("addLine")}
							</Button>
						</div>
					</div>
					{panel.error && <p className="text-xs text-rose-400">{panel.error}</p>}
					<Button
						variant="outline"
						className={small}
						disabled={running}
						onClick={async () => {
							const r = await comicApi.run(workspace, work, "comic.panel", { panelId: panel.id });
							if (r) toast(t("started", { title: t("panelN", { n }) }));
						}}
					>
						{running && <LoaderCircle className="size-3.5 animate-spin" />}
						{panel.imagePath ? t("redraw") : t("draw")}
					</Button>
				</div>
			</div>
		</div>
	);
}

function DialogueRow({ line, comic, onSave, onRemove }: { line: { speaker?: string; text: string }; comic: Comic; onSave: (l: { speaker?: string; text: string }) => void; onRemove: () => void }) {
	const t = useT(C);
	const [text, setText] = useState(line.text);
	return (
		<div className="group flex items-center gap-1.5">
			<Face name={line.speaker || "?"} />
			<Select className="w-24" aria-label={t("speaker")} value={line.speaker ?? ""} onChange={(e) => onSave({ speaker: e.target.value || undefined, text })}>
				<option value="" />
				{comic.characters.map((c) => (
					<option key={c.id}>{c.name}</option>
				))}
			</Select>
			<Input className="serif" aria-label={t("line")} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text !== line.text && onSave({ speaker: line.speaker, text })} />
			<Button variant="danger" className={clsx(small, "hover-reveal")} aria-label={t("remove")} onClick={onRemove}>
				<Trash2 className="size-3.5" />
			</Button>
		</div>
	);
}

function StoryboardDialog({ workspace, work, hasPages, onClose }: { workspace: string; work: string; hasPages: boolean; onClose: () => void }) {
	const t = useT(C);
	const [source, setSource] = useState<"chapter" | "text">("chapter");
	const [chapters, setChapters] = useState<ChapterMeta[]>([]);
	const [chapter, setChapter] = useState("");
	const [text, setText] = useState("");
	const [pages, setPages] = useState(4);
	const [mode, setMode] = useState<"replace" | "append">("replace");
	const [guidance, setGuidance] = useState("");
	useEffect(() => {
		void novelApi.get(workspace, work).then((r) => {
			if (!r) return;
			const written = r.chapters.filter((c) => c.words > 0);
			setChapters(written);
			setChapter(String(written.at(-1)?.number ?? ""));
			if (!written.length) setSource("text");
		});
	}, [workspace, work]);
	const ok = source === "chapter" ? !!chapter : text.trim().length > 20;
	return (
		<Dialog title={t("sbTitle")} onClose={onClose}>
			<div className="space-y-3">
				<div className="flex gap-2">
					<Button variant={source === "chapter" ? "accent" : "outline"} disabled={!chapters.length} onClick={() => setSource("chapter")}>
						{t("sbChapter")}
					</Button>
					<Button variant={source === "text" ? "accent" : "outline"} onClick={() => setSource("text")}>
						{t("sbText")}
					</Button>
				</div>
				{source === "chapter" ? (
					chapters.length ? (
						<Field label={t("sbPickChapter")}>
							<Select value={chapter} onChange={(e) => setChapter(e.target.value)}>
								{chapters.map((c) => (
									<option key={c.number} value={c.number}>
										{c.title}
									</option>
								))}
							</Select>
						</Field>
					) : (
						<p className="text-sm text-ink-400">{t("sbNoChapters")}</p>
					)
				) : (
					<Textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("sbTextPlaceholder")} />
				)}
				<div className="grid grid-cols-2 gap-3">
					<Field label={t("sbPages")}>
						<Input type="number" min={1} max={20} value={pages} onChange={(e) => setPages(Math.max(1, Math.min(20, Number(e.target.value) || 1)))} />
					</Field>
					{hasPages && (
						<Field label={t("sbMode")}>
							<Select value={mode} onChange={(e) => setMode(e.target.value as "replace" | "append")}>
								<option value="replace">{t("sbReplace")}</option>
								<option value="append">{t("sbAppend")}</option>
							</Select>
						</Field>
					)}
				</div>
				<Field label={t("sbGuidance")}>
					<Textarea rows={2} value={guidance} onChange={(e) => setGuidance(e.target.value)} />
				</Field>
				<div className="flex justify-end gap-2">
					<Button variant="ghost" onClick={onClose}>
						{t("cancel")}
					</Button>
					<Button
						variant="accent"
						disabled={!ok}
						onClick={async () => {
							const input = source === "chapter" ? { chapter: Number(chapter) } : { text };
							const r = await comicApi.run(workspace, work, "comic.storyboard", { ...input, pages, mode: hasPages ? mode : "replace", guidance: guidance || undefined });
							if (r) {
								toast(t("started", { title: t("sbTitle") }));
								onClose();
							}
						}}
					>
						{t("sbStart")}
					</Button>
				</div>
			</div>
		</Dialog>
	);
}

function CharacterCard({ ch, workspace, work, jobs, onChange }: { ch: ComicCharacter; workspace: string; work: string; jobs: StudioJob[]; onChange: (c: Comic) => void }) {
	const t = useT(C);
	const src = useImage(workspace, work, ch.refPath);
	const [name, setName] = useState(ch.name);
	const [looks, setLooks] = useState(ch.appearance);
	useEffect(() => {
		setName(ch.name);
		setLooks(ch.appearance);
	}, [ch.name, ch.appearance]);
	const running = jobs.some((j) => j.work === work && j.kind === "comic.character" && (j.status === "running" || j.status === "queued") && (j.input as { id?: string }).id === ch.id);
	const save = async (item: Record<string, unknown>) => {
		const r = await comicApi.character(workspace, work, "upsert", { id: ch.id, ...item });
		if (r) onChange(r.comic);
	};
	return (
		<div className="rounded-xl border hairline bg-ink-900 p-3">
			<div className="flex gap-3">
				<div className="w-20 shrink-0">
					{src ? <img src={src} alt={ch.name} className="aspect-[3/4] w-full rounded-lg object-cover" /> : <div className="grid aspect-[3/4] w-full place-items-center rounded-lg bg-ink-850 text-ink-500"><ImageIcon className="size-4" /></div>}
					{ch.refPath && <div className="mt-1 text-center">{ch.locked ? <Badge tone="moss">{t("locked")}</Badge> : <Badge tone="ember">{t("unlocked")}</Badge>}</div>}
				</div>
				<div className="min-w-0 flex-1 space-y-2">
					<Input aria-label={t("name")} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== ch.name && void save({ name })} />
					<Textarea aria-label={t("appearance")} rows={3} placeholder={t("appearance")} value={looks} onChange={(e) => setLooks(e.target.value)} onBlur={() => looks !== ch.appearance && void save({ appearance: looks })} />
				</div>
			</div>
			<div className="mt-2 flex flex-wrap gap-1.5">
				<Button
					variant="outline"
					className={small}
					disabled={running || !looks.trim()}
					onClick={async () => {
						if (looks !== ch.appearance) await save({ appearance: looks });
						const r = await comicApi.run(workspace, work, "comic.character", { id: ch.id });
						if (r) toast(t("started", { title: ch.name }));
					}}
				>
					{running && <LoaderCircle className="size-3.5 animate-spin" />}
					{ch.refPath ? t("remakeSheet") : t("makeSheet")}
				</Button>
				{ch.refPath && (
					<Button variant={ch.locked ? "ghost" : "accent"} className={small} onClick={() => void save({ locked: !ch.locked })}>
						{ch.locked ? <LockOpen className="size-3.5" /> : <Lock className="size-3.5" />}
						{ch.locked ? t("unlock") : t("lock")}
					</Button>
				)}
				<Button
					variant="danger"
					className={small}
					onClick={async () => {
						if (!(await confirmDialog(ch.name, { danger: true, confirmLabel: t("remove") }))) return;
						const r = await comicApi.character(workspace, work, "delete", { id: ch.id });
						if (r) onChange(r.comic);
					}}
				>
					<Trash2 className="size-3.5" />
				</Button>
			</div>
		</div>
	);
}

export function ComicPane({ workspace, work, item, jobs }: PaneProps) {
	const t = useT(C);
	const w = work.name;
	const { comic, presets, reload, setComic } = useComic(workspace, w, jobs);
	const [tab, setTab] = useState<"preview" | "panels">("preview");
	const [asking, setAsking] = useState(false);
	const [busy, setBusy] = useState(false);
	const [models, setModels] = useState<{ value: string; label: string }[]>([]);
	const page = comic?.pages.find((p) => p.id === item) ?? comic?.pages[0];
	const [svg, setSvg] = useState<PageSvg | undefined>();
	const painted = page ? page.panels.map((p) => `${p.id}:${p.imagePath ?? ""}:${p.scene}:${p.shot}:${p.caption ?? ""}:${JSON.stringify(p.dialogue)}`).join("|") : "";

	useEffect(() => {
		void pluginCall<{ providers: { id: string; name: string; enabled?: boolean; models: { id: string; name?: string; kind: string }[] }[] }>("media", "providers.list").then((r) => {
			if (r) setModels(r.providers.filter((p) => p.enabled !== false).flatMap((p) => p.models.filter((m) => m.kind === "image").map((m) => ({ value: `${p.id}/${m.id}`, label: `${p.name} · ${m.name || m.id}` }))));
		});
	}, []);
	useEffect(() => {
		if (!page) return setSvg(undefined);
		let dead = false;
		void comicApi.pageSvg(workspace, w, page.id).then((r) => !dead && r && setSvg({ number: page.number, svg: r.svg, width: r.width, height: r.height }));
		return () => {
			dead = true;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [workspace, w, page?.id, painted]);

	if (!comic) return <PaneLayout title={t("pages")}>{null}</PaneLayout>;

	const running = page ? panelJobs(jobs, w).some((j) => page.panels.some((p) => p.id === (j.input as { panelId?: string }).panelId)) : false;
	const allPages = async (): Promise<PageSvg[]> => {
		const out: PageSvg[] = [];
		for (const p of comic.pages) {
			const r = await comicApi.pageSvg(workspace, w, p.id);
			if (r) out.push({ number: p.number, svg: r.svg, width: r.width, height: r.height });
		}
		return out;
	};
	const doExport = async (what: "png" | "long" | "pdf" | "zip" | "svg") => {
		if (!comic.pages.length) return toast(t("noPages"));
		setBusy(true);
		try {
			if (what === "svg") {
				const r = await comicApi.exportSvg(workspace, w);
				if (r) toast(t("exportedFiles", { n: r.files.length }));
			} else if (what === "png") {
				if (svg) download(new Blob([(await pagesToPngs([svg]))[0]!.data as BlobPart], { type: "image/png" }), `${work.title}-${String(svg.number).padStart(2, "0")}.png`);
			} else {
				const pages = await allPages();
				if (what === "long") download(await longImage(pages), `${work.title}-长图.png`);
				else if (what === "pdf") download(await pagesToPdf(pages), `${work.title}.pdf`);
				else download(await pagesToZip(pages), `${work.title}.zip`);
			}
			if (what !== "svg") toast(t("exported"));
		} catch (err) {
			toast(err instanceof Error ? err.message : String(err), "error");
		} finally {
			setBusy(false);
		}
	};
	const savePatch = async (patch: Record<string, unknown>) => {
		const r = await comicApi.save(workspace, w, patch);
		if (r) setComic(r.comic);
	};

	const sideTabs: SideTab[] = [
		{
			id: "style",
			label: t("style"),
			node: (
				<div className="space-y-3">
					<Field label={t("preset")}>
						<Select value={comic.style.preset} onChange={(e) => void savePatch({ style: { preset: e.target.value, prompt: presets[e.target.value] ?? comic.style.prompt } })}>
							{Object.keys(presets).map((k) => (
								<option key={k}>{k}</option>
							))}
							{!presets[comic.style.preset] && <option>{comic.style.preset}</option>}
						</Select>
					</Field>
					<Field label={t("stylePrompt")}>
						<Textarea key={comic.style.prompt} rows={3} defaultValue={comic.style.prompt} onBlur={(e) => e.target.value !== comic.style.prompt && void savePatch({ style: { prompt: e.target.value } })} />
					</Field>
					<Field label={t("imageModel")} hint={t("modelHint")}>
						<Select value={comic.imageModel ?? ""} onChange={(e) => void savePatch({ imageModel: e.target.value })}>
							<option value="">{t("modelDefault")}</option>
							{models.map((m) => (
								<option key={m.value} value={m.value}>
									{m.label}
								</option>
							))}
						</Select>
					</Field>
				</div>
			),
		},
		{
			id: "characters",
			label: t("characters"),
			count: comic.characters.length,
			node: (
				<>
					<p className="text-xs text-ink-500">{t("charsHint")}</p>
					<div className="space-y-2">
						{comic.characters.map((c) => (
							<CharacterCard key={c.id} ch={c} workspace={workspace} work={w} jobs={jobs} onChange={setComic} />
						))}
						<Button
							variant="outline"
							className="w-full"
							onClick={async () => {
								const r = await comicApi.character(workspace, w, "upsert", { name: `角色 ${comic.characters.length + 1}` });
								if (r) setComic(r.comic);
							}}
						>
							<Plus className="size-4" />
							{t("addCharacter")}
						</Button>
					</div>
				</>
			),
		},
		{
			id: "export",
			label: t("export"),
			node: (
				<div className="grid gap-1.5">
					{(["png", "long", "pdf", "zip", "svg"] as const).map((k) => (
						<Button key={k} variant="outline" disabled={busy || (k === "png" && !svg)} onClick={() => void doExport(k)}>
							{busy && <LoaderCircle className="size-3.5 animate-spin" />}
							{t(k === "png" ? "exportPng" : k === "long" ? "exportLong" : k === "pdf" ? "exportPdf" : k === "zip" ? "exportZip" : "exportSvg")}
						</Button>
					))}
				</div>
			),
		},
	];

	if (!page) {
		return (
			<PaneLayout title={t("pages")} sideTabs={sideTabs} accent="tenghuang">
				<Empty icon={<ImageIcon className="size-5" />} title={t("emptyTitle")}>
					<p>{t("emptyHint")}</p>
					<Button variant="accent" className="mt-3" onClick={() => setAsking(true)}>
						{t("storyboard")}
					</Button>
				</Empty>
				{asking && <StoryboardDialog workspace={workspace} work={w} hasPages={false} onClose={() => setAsking(false)} />}
			</PaneLayout>
		);
	}

	return (
		<PaneLayout
			title={page.title ? `${t("pageN", { n: page.number })} · ${page.title}` : t("pageN", { n: page.number })}
			state={
				<>
					<StateBadge state={pageState(page, jobs, w)} />
					<div className="ml-2 inline-flex gap-0.5 rounded-[10px] bg-ink-850 p-0.5">
						{(["preview", "panels"] as const).map((k) => (
							<button key={k} type="button" onClick={() => setTab(k)} className={clsx("h-7 rounded-lg px-3 text-sm", tab === k ? "bg-pop font-medium text-ink-100 shadow-[0_1px_2px_rgb(0_0_0/0.1)]" : "text-ink-500 hover:text-ink-200")}>
								{t(k === "preview" ? "tabPreview" : "tabPanels")}
							</button>
						))}
					</div>
				</>
			}
			sideTabs={sideTabs}
			accent="tenghuang"
			actions={
				<>
					<Button variant="outline" className="max-md:hidden" onClick={() => setAsking(true)}>
						{t("restoryboard")}
					</Button>
					<Button
						variant="accent"
						disabled={running || !page.panels.length}
						onClick={async () => {
							const all = page.panels.every((p) => p.status === "done");
							const r = await comicApi.run(workspace, w, "comic.panel", { pageId: page.id, all });
							if (r) toast(r.jobs.length ? t("started", { title: t("pageN", { n: page.number }) }) : t("stDone"));
						}}
					>
						{running && <LoaderCircle className="size-3.5 animate-spin" />}
						{page.panels.every((p) => p.status === "done") ? t("renderAll") : t("renderPage")}
					</Button>
				</>
			}
		>
			<div className="mx-auto max-w-3xl p-4 @3xl:p-6">
				{tab === "preview" ? (
					svg ? (
						<img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.svg)}`} alt="" className="mx-auto w-full max-w-xl rounded-lg border hairline bg-white" />
					) : null
				) : (
					<div className="space-y-3">
						<Field label={t("pageTitle")}>
							<Input key={page.id + page.title} defaultValue={page.title} onBlur={async (e) => e.target.value !== page.title && (await comicApi.page(workspace, w, "title", page.id, { title: e.target.value })) && reload()} />
						</Field>
						{page.panels.map((p, i) => (
							<PanelCard key={p.id} n={i + 1} panel={p} page={page} comic={comic} workspace={workspace} work={w} jobs={jobs} onChange={setComic} />
						))}
						<div className="flex gap-2">
							<Button
								variant="outline"
								onClick={async () => {
									const r = await comicApi.panel(workspace, w, page.id, "add", undefined);
									if (r) setComic(r.comic);
								}}
							>
								<Plus className="size-4" />
								{t("addPanel")}
							</Button>
							<Button
								variant="danger"
								onClick={async () => {
									if (!(await confirmDialog(t("deletePageConfirm", { n: page.number }), { danger: true }))) return;
									if (await comicApi.page(workspace, w, "delete", page.id)) reload();
								}}
							>
								{t("deletePage")}
							</Button>
						</div>
					</div>
				)}
			</div>
			{asking && <StoryboardDialog workspace={workspace} work={w} hasPages onClose={() => setAsking(false)} />}
		</PaneLayout>
	);
}
