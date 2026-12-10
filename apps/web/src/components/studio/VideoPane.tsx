import clsx from "clsx";
import { ArrowDown, ArrowUp, Check, Film, LoaderCircle, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { confirmDialog } from "../../lib/dialogs.ts";
import { useT } from "../../lib/i18n.ts";
import { onPluginChange, pluginCall, toast } from "../../lib/store.ts";
import { Badge, Button, Dialog, Empty, Field, Input, Select, Textarea } from "../ui.tsx";
import type { StudioJob } from "./api.ts";
import { PaneLayout, type SideTab } from "./layout.tsx";
import { Face } from "./people.tsx";
import { showContextMenu } from "../../lib/contextMenu.ts";
import { type ChapterMeta, novelApi } from "./novelApi.ts";
import type { PaneProps } from "./sections.tsx";
import { V } from "./videoCopy.ts";
import { type Video, type VideoEstimate, type VideoShot, videoApi } from "./videoApi.ts";

const small = "px-2.5 py-0.5 text-xs";

interface Loaded {
	video: Video;
	cameras: string[];
	shotTypes: string[];
	ffmpeg: boolean;
}

function useVideo(workspace: string, work: string, jobs: StudioJob[]) {
	const [data, setData] = useState<Loaded | undefined>();
	const seq = useRef(0);
	const reload = useCallback(() => {
		const mine = ++seq.current;
		void videoApi.get(workspace, work).then((r) => r && mine === seq.current && setData(r));
	}, [workspace, work]);
	useEffect(() => {
		setData(undefined);
		reload();
		return onPluginChange("studio", reload);
	}, [reload]);
	const finished = useMemo(
		() =>
			jobs
				.filter((j) => j.work === work && j.kind.startsWith("video.") && (j.status === "done" || j.status === "failed"))
				.map((j) => `${j.id}:${j.status}`)
				.join(","),
		[jobs, work],
	);
	useEffect(() => {
		if (finished) reload();
	}, [finished, reload]);
	return { data, reload, setVideo: (video: Video) => setData((d) => (d ? { ...d, video } : d)) };
}

const shotJobs = (jobs: StudioJob[], work: string, kind: string, shotId: string) => jobs.filter((j) => j.work === work && j.kind === kind && (j.status === "running" || j.status === "queued") && (j.input as { shotId?: string }).shotId === shotId);

const imageCache = new Map<string, string>();
function useFrame(workspace: string, work: string, path?: string) {
	const key = path ? `${workspace}|${work}|${path}` : "";
	const [src, setSrc] = useState<string | undefined>(key ? imageCache.get(key) : undefined);
	useEffect(() => {
		if (!path) return setSrc(undefined);
		const hit = imageCache.get(key);
		if (hit) return setSrc(hit);
		let dead = false;
		void videoApi.file(workspace, work, path).then((r) => {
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

/** One shot on the film strip: as wide as it is long, with its first frame when there is one. */
function FilmFrame({ shot, workspace, work, selected, onPick }: { shot: VideoShot; workspace: string; work: string; selected: boolean; onPick: () => void }) {
	const t = useT(V);
	const src = useFrame(workspace, work, shot.framePath);
	const state = shot.videoStatus === "done" ? "bg-[#12a566]" : shot.videoStatus === "failed" || shot.frameStatus === "failed" ? "bg-rose-400" : shot.frameStatus === "approved" ? "bg-[var(--dian)]" : "bg-white/30";
	return (
		<button type="button" onClick={onPick} aria-label={t("shotN", { n: shot.number })} className={clsx("frame h-[62px] min-w-[44px] text-left", selected && "frame-sel")} style={{ flex: Math.max(1, shot.duration), backgroundImage: src ? `url(${src})` : undefined }}>
			<span className="absolute bottom-1 left-1.5 text-xs text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.6)]">{shot.number} · {shot.duration}s</span>
			<span className={clsx("absolute top-1.5 right-1.5 size-[7px] rounded-full", state)} />
		</button>
	);
}

function State({ shot, busy }: { shot: VideoShot; busy: boolean }) {
	const t = useT(V);
	if (busy || shot.videoStatus === "running")
		return (
			<Badge tone="ember">
				<LoaderCircle className="mr-1 size-3 animate-spin" />
				{t("stRunning")}
			</Badge>
		);
	if (shot.videoStatus === "failed" || shot.frameStatus === "failed") return <Badge tone="rose">{t("stFailed")}</Badge>;
	return shot.videoStatus === "done" ? <Badge tone="moss">{t("stDone")}</Badge> : <Badge>{t("stEmpty")}</Badge>;
}

const dialogueText = (s: VideoShot) => s.dialogue.map((l) => (l.speaker ? `${l.speaker}：${l.text}` : l.text)).join("\n");
const parseDialogue = (text: string) =>
	text
		.split("\n")
		.map((l) => l.trim())
		.filter(Boolean)
		.map((l) => {
			const m = /^([^：:]{1,20})[：:](.+)$/.exec(l);
			return m ? { speaker: m[1]!.trim(), text: m[2]!.trim() } : { text: l };
		});

function ShotCard({ shot, video, cameras, shotTypes, workspace, work, jobs, onChange, onAskVideo }: { shot: VideoShot; video: Video; cameras: string[]; shotTypes: string[]; workspace: string; work: string; jobs: StudioJob[]; onChange: (v: Video) => void; onAskVideo: (shotId: string) => void }) {
	const t = useT(V);
	const src = useFrame(workspace, work, shot.framePath);
	const framing = shotJobs(jobs, work, "video.frame", shot.id).length > 0;
	const making = shotJobs(jobs, work, "video.shot", shot.id).length > 0;
	const [action, setAction] = useState(shot.action);
	const [lines, setLines] = useState(dialogueText(shot));
	useEffect(() => setAction(shot.action), [shot.action]);
	useEffect(() => setLines(dialogueText(shot)), [shot.dialogue]); // eslint-disable-line react-hooks/exhaustive-deps
	const edit = async (patch: Record<string, unknown>) => {
		const r = await videoApi.shot(workspace, work, "edit", shot.id, patch);
		if (r) onChange(r.video);
	};
	const act = async (a: "approve" | "delete" | "move", patch: Record<string, unknown> = {}) => {
		const r = await videoApi.shot(workspace, work, a, shot.id, patch);
		if (r) onChange(r.video);
	};
	const frameJob = async () => {
		const r = await videoApi.run(workspace, work, "video.frame", { shotId: shot.id });
		if (r) toast(t("started", { n: r.jobs.length }));
	};
	return (
		<div id={`shot-${shot.id}`} className="studio-card group scroll-mt-4 p-4">
			<div className="mb-2.5 flex items-center gap-2">
				<span className="text-sm font-semibold text-[var(--dian)]">{t("shotN", { n: shot.number })}</span>
				<State shot={shot} busy={making} />
				<span className="flex-1" />
				<span className="hover-reveal flex items-center gap-1">
				<button type="button" aria-label={t("moveUp")} title={t("moveUp")} disabled={shot.number === 1} onClick={() => void act("move", { to: shot.number - 2 })} className="rounded-md p-1 text-ink-400 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-30">
					<ArrowUp className="size-3.5" />
				</button>
				<button type="button" aria-label={t("moveDown")} title={t("moveDown")} disabled={shot.number === video.shots.length} onClick={() => void act("move", { to: shot.number })} className="rounded-md p-1 text-ink-400 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-30">
					<ArrowDown className="size-3.5" />
				</button>
				<button type="button" aria-label={t("remove")} title={t("remove")} onClick={() => void act("delete")} className="rounded-md p-1 text-ink-400 hover:bg-ink-800 hover:text-rose-400">
					<Trash2 className="size-3.5" />
				</button>
				</span>
			</div>
			<div className="grid gap-4 md:grid-cols-[15rem_1fr]">
				<div className="space-y-2">
					<div className="letterbox">{src ? <img src={src} alt="" className="size-full object-cover" /> : framing ? <LoaderCircle className="size-4 animate-spin" /> : t("noFrame")}</div>
					{(() => {
						const hasFrame = Boolean(shot.framePath);
						const approved = shot.frameStatus === "approved";
						const next = !hasFrame ? 1 : !approved ? 2 : 3;
						const stepCls = (n: number) => (n === next ? undefined : n < next ? "text-ink-400" : "opacity-45");
						return (
							<div className="flex flex-wrap items-center gap-1.5">
								<Button variant={next === 1 ? "accent" : "outline"} className={clsx(small, stepCls(1))} disabled={framing} onClick={() => void frameJob()}>
									{framing && <LoaderCircle className="size-3.5 animate-spin" />}① {hasFrame ? t("redrawFrame") : t("drawFrame")}
								</Button>
								<span className="text-ink-600">›</span>
								<Button variant={next === 2 ? "accent" : "outline"} className={clsx(small, stepCls(2))} disabled={!hasFrame} onClick={() => void act("approve", { approved: !approved })}>
									<Check className="size-3.5" />② {approved ? t("approved") : t("approve")}
								</Button>
								<span className="text-ink-600">›</span>
								<Button variant={next === 3 ? "accent" : "outline"} className={clsx(small, stepCls(3))} disabled={making || (hasFrame && !approved)} onClick={() => onAskVideo(shot.id)}>
									{making && <LoaderCircle className="size-3.5 animate-spin" />}③ {shot.videoPath ? t("remakeVideo") : t("makeVideo")}
								</Button>
							</div>
						);
					})()}
					{(shot.frameError || shot.videoError || shot.audioError) && <p className="text-xs text-rose-400">{shot.frameError ?? shot.videoError ?? shot.audioError}</p>}
					{shot.videoPath && <p className="truncate text-xs text-ink-500">{shot.videoPath}</p>}
				</div>
				<div className="space-y-2">
					<div className="grid grid-cols-[1fr_1fr_5rem] gap-2">
						<Field label={t("shotType")}>
							<Select value={shot.shotType} onChange={(e) => void edit({ shotType: e.target.value })}>
								{shotTypes.map((s) => (
									<option key={s}>{s}</option>
								))}
							</Select>
						</Field>
						<Field label={t("camera")}>
							<Select value={shot.camera} onChange={(e) => void edit({ camera: e.target.value })}>
								{cameras.map((s) => (
									<option key={s}>{s}</option>
								))}
							</Select>
						</Field>
						<Field label={t("duration")}>
							<Input type="number" min={2} max={15} value={shot.duration} onChange={(e) => void edit({ duration: Number(e.target.value) })} />
						</Field>
					</div>
					<Field label={t("action")}>
						<Textarea rows={3} value={action} onChange={(e) => setAction(e.target.value)} onBlur={() => action !== shot.action && void edit({ action })} />
					</Field>
					<Field label={t("dialogue")} hint={t("dialogueHint")}>
						<Textarea rows={2} value={lines} onChange={(e) => setLines(e.target.value)} onBlur={() => lines !== dialogueText(shot) && void edit({ dialogue: parseDialogue(lines) })} />
					</Field>
				</div>
			</div>
		</div>
	);
}

function ScriptDialog({ workspace, work, hasScript, onClose }: { workspace: string; work: string; hasScript: boolean; onClose: () => void }) {
	const t = useT(V);
	const [source, setSource] = useState<"chapter" | "text">("chapter");
	const [chapters, setChapters] = useState<ChapterMeta[]>([]);
	const [chapter, setChapter] = useState("");
	const [text, setText] = useState("");
	const [seconds, setSeconds] = useState(60);
	const [guidance, setGuidance] = useState("");
	useEffect(() => {
		void novelApi.get(workspace, work).then((r) => {
			if (!r) return;
			const written = r.chapters.filter((c) => c.words > 0);
			setChapters(written);
			if (written.length) setChapter(String(written.at(-1)!.number));
			else setSource("text");
		});
	}, [workspace, work]);
	const ok = source === "chapter" ? !!chapter : !!text.trim();
	const go = async () => {
		if (hasScript && !(await confirmDialog(t("replanWarn")))) return;
		const r = await videoApi.run(workspace, work, "video.script", { chapter: source === "chapter" ? Number(chapter) : undefined, text: source === "text" ? text : undefined, seconds, guidance });
		if (r) {
			toast(t("started", { n: r.jobs.length }));
			onClose();
		}
	};
	return (
		<Dialog title={t("writeScript")} onClose={onClose}>
			<div className="flex gap-2">
				<Button variant={source === "chapter" ? "accent" : "outline"} disabled={!chapters.length} onClick={() => setSource("chapter")}>
					{t("fromChapter")}
				</Button>
				<Button variant={source === "text" ? "accent" : "outline"} onClick={() => setSource("text")}>
					{t("fromText")}
				</Button>
			</div>
			{source === "chapter" ? (
				<Field label={t("chapter")}>
					<Select value={chapter} onChange={(e) => setChapter(e.target.value)}>
						{chapters.map((c) => (
							<option key={c.number} value={c.number}>
								{c.title ? `${c.number} · ${c.title}` : c.number}
							</option>
						))}
					</Select>
				</Field>
			) : (
				<Field label={t("storyText")}>
					<Textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} />
				</Field>
			)}
			<Field label={t("seconds")}>
				<Input type="number" min={10} max={600} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} />
			</Field>
			<Field label={t("guidance")}>
				<Input value={guidance} onChange={(e) => setGuidance(e.target.value)} />
			</Field>
			<div className="flex justify-end gap-2">
				<Button variant="ghost" onClick={onClose}>
					{t("cancel")}
				</Button>
				<Button variant="accent" disabled={!ok} onClick={() => void go()}>
					{t("writeScript")}
				</Button>
			</div>
		</Dialog>
	);
}

function CostDialog({ est, onGo, onClose }: { est: VideoEstimate; onGo: () => void; onClose: () => void }) {
	const t = useT(V);
	return (
		<Dialog title={t("confirmTitle")} onClose={onClose}>
			<p className="text-sm text-ink-200">{t("confirmBody", { n: est.shots, s: est.seconds, m: est.model })}</p>
			<p className="text-sm text-ink-200">{est.estimate ? t("confirmCost", { a: est.estimate.amount, c: est.estimate.currency }) : t("confirmUnknown")}</p>
			<p className="text-xs text-ink-500">{t("confirmToday", { u: est.spentToday, l: est.dailyLimit || "—" })}</p>
			<div className="flex justify-end gap-2">
				<Button variant="ghost" onClick={onClose}>
					{t("cancel")}
				</Button>
				<Button variant="accent" onClick={onGo}>
					{t("confirmGo")}
				</Button>
			</div>
		</Dialog>
	);
}

export function VideoPane({ workspace, work, jobs }: PaneProps) {
	const t = useT(V);
	const w = work.name;
	const { data, setVideo } = useVideo(workspace, w, jobs);
	const [scriptOpen, setScriptOpen] = useState(false);
	const [picked, setPicked] = useState<string | undefined>();
	const [cost, setCost] = useState<{ est: VideoEstimate; shotId?: string } | undefined>();
	const [imageModels, setImageModels] = useState<{ value: string; label: string }[]>([]);
	const [videoModels, setVideoModels] = useState<{ value: string; label: string }[]>([]);
	useEffect(() => {
		void pluginCall<{ providers: { id: string; name: string; enabled?: boolean; models: { id: string; name?: string; kind: string }[] }[] }>("media", "providers.list").then((r) => {
			if (!r) return;
			const pick = (kind: string) => r.providers.filter((p) => p.enabled !== false).flatMap((p) => p.models.filter((m) => m.kind === kind).map((m) => ({ value: `${p.id}/${m.id}`, label: `${p.name} · ${m.name || m.id}` })));
			setImageModels(pick("image"));
			setVideoModels(pick("video"));
		});
	}, []);
	if (!data) return <PaneLayout title={t("title")}>{null}</PaneLayout>;
	const { video, cameras, shotTypes, ffmpeg } = data;
	const composing = jobs.some((j) => j.work === w && j.kind === "video.compose" && (j.status === "running" || j.status === "queued"));
	const save = async (patch: Record<string, unknown>) => {
		const r = await videoApi.save(workspace, w, patch);
		if (r) setVideo(r.video);
	};
	const run = async (kind: Parameters<typeof videoApi.run>[2], input: Record<string, unknown> = {}) => {
		const r = await videoApi.run(workspace, w, kind, input);
		if (r) toast(r.jobs.length ? t("started", { n: r.jobs.length }) : t("nothing"));
	};
	const askVideos = async (shotId?: string) => {
		const est = await videoApi.estimate(workspace, w, shotId);
		if (!est) return;
		if (!est.shots) return toast(t("nothing"));
		if (est.needsConfirm) setCost({ est, shotId });
		else void run("video.shot", { shotId, all: !shotId, confirmed: true });
	};
	const replan = async () => {
		if (video.shots.length && !(await confirmDialog(t("replanWarn")))) return;
		void run("video.plan");
	};
	const sideTabs: SideTab[] = [
		{ id: "style", label: t("style"), node: <>
				<div className="space-y-3">
					<Textarea rows={3} defaultValue={video.style} key={video.style} onBlur={(e) => e.target.value !== video.style && void save({ style: e.target.value })} />
					<Field label={t("aspect")}>
					<div className="inline-flex gap-0.5 rounded-[10px] bg-ink-850 p-0.5">
						{["16:9", "9:16", "1:1"].map((a) => (
							<button key={a} type="button" onClick={() => void save({ aspect: a })} className={clsx("h-7 rounded-lg px-3 text-sm", video.aspect === a ? "bg-pop font-medium text-ink-100 shadow-[0_1px_2px_rgb(0_0_0/0.1)]" : "text-ink-500 hover:text-ink-200")}>
								{a}
							</button>
						))}
					</div>
				</Field>
					<Field label={t("voice")}>
						<Select value={video.voice.engine} onChange={(e) => void save({ voice: { engine: e.target.value } })}>
							<option value="off">{t("voiceOff")}</option>
							<option value="edge">{t("voiceEdge")}</option>
							<option value="local">{t("voiceLocal")}</option>
							<option value="api">{t("voiceApi")}</option>
						</Select>
					</Field>
					<Field label={t("imageModel")}>
						<Select value={video.imageModel ?? ""} onChange={(e) => void save({ imageModel: e.target.value })}>
							<option value="">{t("defaultModel")}</option>
							{imageModels.map((m) => (
								<option key={m.value} value={m.value}>
									{m.label}
								</option>
							))}
						</Select>
					</Field>
					<Field label={t("videoModel")}>
						<Select value={video.videoModel ?? ""} onChange={(e) => void save({ videoModel: e.target.value })}>
							<option value="">{t("defaultModel")}</option>
							{videoModels.map((m) => (
								<option key={m.value} value={m.value}>
									{m.label}
								</option>
							))}
						</Select>
					</Field>
				</div>
			</> },
		{ id: "cast", label: t("cast"), count: video.cast.length, node: <>
				<div className="space-y-2">
					<p className="text-xs text-ink-500">{t("castHint")}</p>
					{video.cast.map((c) => (
						<Field key={c.name} label={c.name}>
							<Textarea rows={2} defaultValue={c.appearance} onBlur={(e) => e.target.value !== c.appearance && void save({ cast: video.cast.map((x) => (x.name === c.name ? { ...x, appearance: e.target.value } : x)) })} />
						</Field>
					))}
				</div>
			</> },
	];
	const scriptMenu = (e: React.MouseEvent<HTMLElement>) => {
		const r = e.currentTarget.getBoundingClientRect();
		showContextMenu(r.right - 150, r.bottom + 4, [
			{ label: video.script ? t("rewriteScript") : t("writeScript"), run: () => setScriptOpen(true) },
			...(video.script ? [{ label: video.shots.length ? t("replanShots") : t("planShots"), run: () => void replan() }] : []),
		]);
	};
	const goToShot = (id: string) => document.getElementById(`shot-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
	return (
		<>
			<PaneLayout
				title={video.title || work.title}
				meta={video.shots.length ? `${video.shots.length} · ${video.shots.reduce((n, s) => n + s.duration, 0)}s` : undefined}
				sideTabs={sideTabs}
				accent="dian"
				actions={
					<>
						<Button variant="outline" onClick={scriptMenu}>
							{t("script")} <span className="text-ink-500">⌄</span>
						</Button>
						<Button variant="accent" disabled={!video.shots.length || composing || !ffmpeg} title={ffmpeg ? undefined : t("noFfmpeg")} onClick={() => void run("video.compose")}>
							{composing && <LoaderCircle className="size-3.5 animate-spin" />}
							{t("compose")}
						</Button>
					</>
				}
			>
				<div className="mx-auto max-w-[960px] space-y-3.5 p-4 @3xl:px-8 @3xl:py-5">
					{!ffmpeg && (
						<div className="flex items-center gap-2.5 rounded-xl bg-amber-400/10 px-3.5 py-2.5 text-sm text-amber-400">
							⚠ {t("noFfmpeg")}
							<a href="https://ffmpeg.org/download.html" target="_blank" rel="noreferrer" className="ml-auto text-xs underline">
								{t("howInstall")}
							</a>
						</div>
					)}
					{video.output && (
						<div className="studio-card p-3.5 text-sm text-ink-200">
							<span className="font-semibold">{t("composed")}</span> · {t("composedMeta", { s: video.output.seconds })}
							<p className="mt-1 truncate text-xs text-ink-500">{t("exportPath", { p: video.output.path })}</p>
						</div>
					)}
					{!video.shots.length ? (
						<Empty icon={<Film className="size-5" />} title={video.script ? t("noShots") : t("scriptEmpty")}>
							{video.script ? t("noShotsHint") : t("scriptHint")}
						</Empty>
					) : (
						<>
							<div className="film">
								<div className="mx-0.5 mt-1 mb-2.5 flex items-center text-xs text-white/60">
									<span className="flex-1">00:00</span>
									<Button variant="ghost" className={clsx(small, "!text-white/90 hover:!bg-white/10")} onClick={() => void run("video.frame", { all: false })}>
										{t("allFrames")}
									</Button>
									<Button variant="ghost" className={clsx(small, "!text-white/90 hover:!bg-white/10")} onClick={() => void askVideos()}>
										{t("allVideos")}
									</Button>
									<span className="ml-2.5">{String(Math.floor(video.shots.reduce((n, s) => n + s.duration, 0) / 60)).padStart(2, "0")}:{String(video.shots.reduce((n, s) => n + s.duration, 0) % 60).padStart(2, "0")}</span>
								</div>
								<div className="flex gap-1">
									{video.shots.map((s) => (
										<FilmFrame key={s.id} shot={s} workspace={workspace} work={w} selected={picked === s.id} onPick={() => (setPicked(s.id), goToShot(s.id))} />
									))}
								</div>
							</div>
							{video.shots.map((s) => (
								<ShotCard key={s.id} shot={s} video={video} cameras={cameras} shotTypes={shotTypes} workspace={workspace} work={w} jobs={jobs} onChange={setVideo} onAskVideo={(id) => void askVideos(id)} />
							))}
						</>
					)}
					<Button
						variant="ghost"
						className={small}
						onClick={async () => {
							const r = await videoApi.shot(workspace, w, "add");
							if (r) setVideo(r.video);
						}}
					>
						<Plus className="size-3.5" />
						{t("addShot")}
					</Button>
				</div>
			</PaneLayout>
			{scriptOpen && <ScriptDialog workspace={workspace} work={w} hasScript={!!video.script} onClose={() => setScriptOpen(false)} />}
			{cost && (
				<CostDialog
					est={cost.est}
					onClose={() => setCost(undefined)}
					onGo={() => {
						void run("video.shot", { shotId: cost.shotId, all: !cost.shotId, confirmed: true });
						setCost(undefined);
					}}
				/>
			)}
		</>
	);
}
