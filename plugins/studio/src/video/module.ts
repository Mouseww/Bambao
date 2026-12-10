import { Type } from "typebox";
import type { StudioJob } from "../jobs.ts";
import { splitChapter } from "../novel/format.ts";
import { str as clean } from "../novel/json.ts";
import { loadNovel, readChapter } from "../novel/model.ts";
import { type MediaCall } from "../comic/render.ts";
import { type Rpc, type StudioRuntime, callLlm, str, workOf, workspaceContaining } from "../runtime.ts";
import { getWork, touchWork, workDir } from "../works.ts";
import { composeVideo, hasFfmpeg } from "./compose.ts";
import { type Aspect, type VideoShot, loadVideo, newId, renumber, totalSeconds, updateVideo } from "./model.ts";
import { CAMERAS, SHOT_TYPES, planShots, writeScript } from "./plan.ts";
import { renderFrame, renderShotVideo, renderVoice } from "./shots.ts";

export const VIDEO_KINDS = ["video.script", "video.plan", "video.frame", "video.shot", "video.voice", "video.compose"] as const;
type VideoKind = (typeof VIDEO_KINDS)[number];

const TITLES: Record<VideoKind, (i: Record<string, unknown>) => string> = {
	"video.script": () => "写剧本",
	"video.plan": () => "拆镜头",
	"video.frame": (i) => `首帧：镜头 ${i.number}`,
	"video.shot": (i) => `生成视频：镜头 ${i.number}`,
	"video.voice": (i) => `配音：镜头 ${i.number}`,
	"video.compose": () => "合成成片",
};
const CATEGORY: Record<VideoKind, "text" | "image" | "video"> = { "video.script": "text", "video.plan": "text", "video.frame": "image", "video.shot": "video", "video.voice": "text", "video.compose": "video" };

const opt = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export function setupVideo(rt: StudioRuntime, rpc: Rpc): void {
	const { ctx, jobs } = rt;
	const call = (plugin: string, name: string): MediaCall => async (method, params) => {
		try {
			return await ctx.callPlugin(plugin, method, params);
		} catch (err) {
			const m = err instanceof Error ? err.message : String(err);
			throw new Error(/pluginMethodNotFound|not found|未找到/i.test(m) ? `${name}没有启用，请在「设置 › Bambao 插件」里打开 ${plugin}` : m);
		}
	};
	const media = call("media", "图片和视频生成插件");
	const speak = async (text: string, engine: string) => (await call("voice", "语音插件")("speak", { text, engine })) as { audio: string; mimeType: string };
	const bump = (workspace: string, work: string) => void touchWork(workspace, work).catch(() => undefined);

	async function planDeps(job: Pick<StudioJob, "workspace" | "work">, signal: AbortSignal) {
		const work = await getWork(job.workspace, job.work);
		const dir = workDir(job.workspace, work.name);
		return { dir, llm: callLlm(ctx, (await loadNovel(dir)).settings.model), signal };
	}

	// ---------- job handlers ----------

	jobs.register("video.script", async (job, run) => {
		const i = job.input as Record<string, unknown>;
		const d = await planDeps(job, run.signal);
		run.progress(0, 1, "写剧本");
		const n = Number(i.chapter);
		let text = opt(i.text);
		let source: { type: "chapter" | "text"; chapter?: number } = { type: "text" };
		if (Number.isInteger(n) && n > 0) {
			const ch = await readChapter(d.dir, n);
			if (!ch) throw new Error(`第 ${n} 章还没有内容`);
			text = splitChapter(ch.text, n).body.slice(0, 9000);
			source = { type: "chapter", chapter: n };
		}
		if (!text) throw new Error("请选一章，或贴一段故事");
		const r = await writeScript(d, { text: text.slice(0, 9000), seconds: Math.max(10, Math.min(Number(i.seconds) || 60, 600)), guidance: opt(i.guidance), source });
		bump(job.workspace, job.work);
		return r;
	});
	jobs.register("video.plan", async (job, run) => {
		const d = await planDeps(job, run.signal);
		run.progress(0, 1, "拆镜头");
		const r = await planShots(d, { guidance: opt((job.input as Record<string, unknown>).guidance) });
		bump(job.workspace, job.work);
		return r;
	});
	jobs.register("video.frame", async (job, run) => {
		const dir = workDir(job.workspace, job.work);
		run.progress(0, 1, "画首帧");
		const r = await renderFrame({ dir, media, signal: run.signal }, str((job.input as Record<string, unknown>).shotId, "shotId"));
		bump(job.workspace, job.work);
		return r;
	});
	jobs.register("video.shot", async (job, run) => {
		const i = job.input as Record<string, unknown>;
		const dir = workDir(job.workspace, job.work);
		run.progress(0, 1, "等待视频模型");
		const r = await renderShotVideo({ dir, media, signal: run.signal }, str(i.shotId, "shotId"), { confirmed: i.confirmed === true });
		bump(job.workspace, job.work);
		return r;
	});
	jobs.register("video.voice", async (job, run) => {
		const dir = workDir(job.workspace, job.work);
		run.progress(0, 1, "配音");
		const r = await renderVoice({ dir, media, signal: run.signal }, str((job.input as Record<string, unknown>).shotId, "shotId"), speak);
		bump(job.workspace, job.work);
		return r;
	});
	jobs.register("video.compose", async (job, run) => {
		const dir = workDir(job.workspace, job.work);
		const r = await composeVideo(dir, { signal: run.signal, progress: run.progress });
		bump(job.workspace, job.work);
		return r;
	});

	const enqueue = (workspace: string, work: string, kind: VideoKind, input: Record<string, unknown>) => jobs.enqueue({ workspace, work, kind, category: CATEGORY[kind], title: TITLES[kind](input), input });
	const busyShots = (workspace: string, work: string, kind: VideoKind) => new Set(jobs.list({ workspace, work }).filter((j) => j.kind === kind && (j.status === "queued" || j.status === "running")).map((j) => (j.input as { shotId?: string }).shotId));

	/** Which shots a per-shot job applies to: the named one, or every shot that still needs it. */
	function targets(shots: VideoShot[], kind: VideoKind, shotId: unknown, all: boolean): VideoShot[] {
		if (typeof shotId === "string" && shotId) return shots.filter((s) => s.id === shotId);
		const needs: Record<string, (s: VideoShot) => boolean> = {
			"video.frame": (s) => s.frameStatus === "empty" || s.frameStatus === "failed",
			"video.shot": (s) => (s.videoStatus === "empty" || s.videoStatus === "failed") && (!s.framePath || s.frameStatus === "approved"),
			"video.voice": (s) => s.dialogue.length > 0 && !s.audioPath,
		};
		return all ? shots : shots.filter(needs[kind] ?? (() => true));
	}

	// ---------- rpc ----------

	rpc("video.get", async (p) => {
		const w = await workOf(ctx, p);
		return { video: await loadVideo(w.dir), cameras: CAMERAS, shotTypes: SHOT_TYPES, ffmpeg: await hasFfmpeg() };
	});
	rpc("video.save", async (p) => {
		const w = await workOf(ctx, p);
		const patch = (p.patch ?? {}) as Record<string, unknown>;
		const video = await updateVideo(w.dir, (v) => {
			if ("title" in patch) v.title = clean(patch.title, 80);
			if (typeof patch.targetSeconds === "number") v.targetSeconds = Math.max(10, Math.min(600, Math.round(patch.targetSeconds)));
			if (patch.aspect === "16:9" || patch.aspect === "9:16" || patch.aspect === "1:1") v.aspect = patch.aspect as Aspect;
			if ("style" in patch) v.style = clean(patch.style, 600) || v.style;
			if ("script" in patch) v.script = clean(patch.script, 12000);
			if ("videoModel" in patch) v.videoModel = opt(patch.videoModel);
			if ("imageModel" in patch) v.imageModel = opt(patch.imageModel);
			const e = (patch.voice as { engine?: string } | undefined)?.engine;
			if (e === "off" || e === "edge" || e === "local" || e === "api") v.voice.engine = e;
			if (Array.isArray(patch.cast)) v.cast = (patch.cast as Record<string, unknown>[]).map((c) => ({ name: clean(c?.name, 40), appearance: clean(c?.appearance, 600) })).filter((c) => c.name);
		});
		return { video };
	});
	rpc("video.shot", async (p) => {
		const w = await workOf(ctx, p);
		const patch = (p.patch ?? {}) as Record<string, unknown>;
		const action = str(p.action, "action");
		const video = await updateVideo(w.dir, (v) => {
			if (action === "add") {
				v.shots.push({ id: newId(), number: 0, title: clean(patch.title, 60) || "新镜头", shotType: "中景", camera: "固定镜头", action: clean(patch.action, 600) || "（描述镜头里发生什么）", characters: [], dialogue: [], duration: 5, frameStatus: "empty", videoStatus: "empty" });
				renumber(v);
				return;
			}
			const idx = v.shots.findIndex((s) => s.id === opt(p.shotId));
			if (idx < 0) throw new Error("镜头不存在");
			const s = v.shots[idx]!;
			if (action === "delete") {
				v.shots.splice(idx, 1);
				renumber(v);
			} else if (action === "move") {
				const to = Math.max(0, Math.min(v.shots.length - 1, Number(patch.to)));
				const [m] = v.shots.splice(idx, 1);
				v.shots.splice(to, 0, m!);
				renumber(v);
			} else if (action === "approve") {
				if (!s.framePath) throw new Error("这个镜头还没有首帧");
				s.frameStatus = patch.approved === false ? "done" : "approved";
			} else if (action === "edit") {
				if ("title" in patch) s.title = clean(patch.title, 60);
				if ("action" in patch && clean(patch.action, 600)) s.action = clean(patch.action, 600);
				if (typeof patch.shotType === "string" && (SHOT_TYPES as readonly string[]).includes(patch.shotType)) s.shotType = patch.shotType;
				if (typeof patch.camera === "string" && (CAMERAS as readonly string[]).includes(patch.camera)) s.camera = patch.camera;
				if (typeof patch.duration === "number") s.duration = Math.max(2, Math.min(15, Math.round(patch.duration)));
				if (Array.isArray(patch.characters)) s.characters = patch.characters.filter((x): x is string => typeof x === "string");
				if (Array.isArray(patch.dialogue)) {
					s.dialogue = (patch.dialogue as Record<string, unknown>[]).flatMap((d) => (clean(d?.text, 120) ? [{ ...(clean(d.speaker, 40) ? { speaker: clean(d.speaker, 40) } : {}), text: clean(d.text, 120) }] : []));
					// New words need new speech.
					s.audioPath = undefined;
				}
			} else throw new Error("不认识的操作");
			v.output = undefined;
		});
		return { video };
	});
	rpc("video.run", async (p) => {
		const w = await workOf(ctx, p);
		const kind = str(p.kind, "kind") as VideoKind;
		if (!VIDEO_KINDS.includes(kind)) throw new Error("不认识的任务");
		const input = (p.input ?? {}) as Record<string, unknown>;
		if (kind === "video.script" || kind === "video.plan" || kind === "video.compose") return { jobs: [enqueue(w.workspace, w.work.name, kind, input)] };
		const v = await loadVideo(w.dir);
		const busy = busyShots(w.workspace, w.work.name, kind);
		const list = targets(v.shots, kind, input.shotId, input.all === true).filter((s) => !busy.has(s.id));
		return { jobs: list.map((s) => enqueue(w.workspace, w.work.name, kind, { shotId: s.id, number: s.number, confirmed: input.confirmed === true })) };
	});
	rpc("video.estimate", async (p) => {
		const w = await workOf(ctx, p);
		const v = await loadVideo(w.dir);
		const list = targets(v.shots, "video.shot", p.shotId, p.all === true);
		const seconds = list.reduce((n, s) => n + s.duration, 0);
		const q = (await media("estimate", { kind: "video", model: v.videoModel, duration: seconds > 0 ? seconds : 5 })) as { model: string; estimate?: { amount: number; currency: string }; spentToday: number; dailyLimit: number; needsConfirm: boolean };
		return { ...q, shots: list.length, seconds };
	});

	// ---------- tools ----------

	const resolveWork = async (cwd: string, name: unknown) => {
		const workspace = await workspaceContaining(ctx, cwd);
		const work = await getWork(workspace, str(name, "work"));
		return { workspace, work, dir: workDir(workspace, work.name) };
	};
	const wait = async (js: StudioJob[], signal: AbortSignal | undefined) => {
		try {
			const done = await Promise.all(js.map((j) => jobs.wait(j.id, signal)));
			return { done, failed: done.filter((j) => j.status !== "done").map((j) => `${j.title}：${j.error ?? j.status}`) };
		} catch (err) {
			for (const j of js)
				try {
					jobs.cancel(j.id);
				} catch {
					// already over
				}
			throw err;
		}
	};
	const reply = (text: string, details?: unknown) => ({ content: [{ type: "text" as const, text }], details });

	ctx.tools.register({
		name: "video_script",
		label: "写视频剧本",
		description: "Write a short-film script, scenes and cast from a novel chapter or a pasted story. Replaces the video's script and clears its shots.",
		parameters: Type.Object({ work: Type.String(), chapter: Type.Optional(Type.Number()), text: Type.Optional(Type.String()), seconds: Type.Optional(Type.Number({ description: "Target length in seconds (default 60)" })), guidance: Type.Optional(Type.String()) }),
		async execute(_id, p, signal, _u, tctx) {
			const w = await resolveWork(tctx.cwd, p.work);
			const { failed } = await wait([enqueue(w.workspace, w.work.name, "video.script", { chapter: p.chapter, text: p.text, seconds: p.seconds, guidance: p.guidance })], signal);
			if (failed.length) throw new Error(failed.join("；"));
			const v = await loadVideo(w.dir);
			return reply(`剧本完成：《${v.title}》，${v.scenes.length} 个场景，角色：${v.cast.map((c) => c.name).join("、")}。下一步用 video_storyboard 拆镜头。`);
		},
	});

	ctx.tools.register({
		name: "video_storyboard",
		label: "拆镜头",
		description: "Split the video's script into a shot list (shot type, camera movement, action, dialogue, seconds).",
		parameters: Type.Object({ work: Type.String(), guidance: Type.Optional(Type.String()) }),
		async execute(_id, p, signal, _u, tctx) {
			const w = await resolveWork(tctx.cwd, p.work);
			const { failed } = await wait([enqueue(w.workspace, w.work.name, "video.plan", { guidance: p.guidance })], signal);
			if (failed.length) throw new Error(failed.join("；"));
			const v = await loadVideo(w.dir);
			return reply(`共 ${v.shots.length} 个镜头，${totalSeconds(v)} 秒：\n${v.shots.map((s) => `${s.number}. [${s.shotType}/${s.camera}/${s.duration}s] ${s.title || s.action.slice(0, 20)}`).join("\n")}`);
		},
	});

	ctx.tools.register({
		name: "video_render_shot",
		label: "生成镜头",
		description:
			"Make shots: draws first frames for shots without one and, when approveFrames is true, accepts them; then makes the videos (this costs money: the user is asked first). Without approveFrames, shots whose frame is not accepted yet are left for the user to approve in the studio page. Give `shot` (number) for one shot, otherwise all that need it.",
		parameters: Type.Object({ work: Type.String(), shot: Type.Optional(Type.Number()), approveFrames: Type.Optional(Type.Boolean()), framesOnly: Type.Optional(Type.Boolean()) }),
		async execute(_id, p, signal, _u, tctx) {
			const w = await resolveWork(tctx.cwd, p.work);
			let v = await loadVideo(w.dir);
			const pick = (list: VideoShot[]) => (p.shot ? list.filter((s) => s.number === p.shot) : list);
			if (!pick(v.shots).length) throw new Error("没有这个镜头");
			const notes: string[] = [];
			const needFrames = pick(v.shots).filter((s) => s.frameStatus === "empty" || s.frameStatus === "failed");
			if (needFrames.length) {
				const { failed } = await wait(needFrames.map((s) => enqueue(w.workspace, w.work.name, "video.frame", { shotId: s.id, number: s.number })), signal);
				notes.push(`首帧：${needFrames.length - failed.length}/${needFrames.length}${failed.length ? `（失败：${failed.join("；")}）` : ""}`);
			}
			if (p.approveFrames)
				await updateVideo(w.dir, (x) => {
					for (const s of pick(x.shots)) if (s.framePath && s.frameStatus === "done") s.frameStatus = "approved";
				});
			if (p.framesOnly) return reply(`${notes.join("；")}。请在创作页确认首帧。`);
			v = await loadVideo(w.dir);
			const todo = pick(v.shots).filter((s) => (s.videoStatus === "empty" || s.videoStatus === "failed") && (!s.framePath || s.frameStatus === "approved"));
			const held = pick(v.shots).filter((s) => s.framePath && s.frameStatus !== "approved" && s.videoStatus !== "done");
			if (held.length) notes.push(`镜头 ${held.map((s) => s.number).join("、")} 的首帧还没确认，先跳过`);
			if (!todo.length) return reply(`${notes.join("；")}。没有可以生成视频的镜头。`);
			const q = (await media("estimate", { kind: "video", model: v.videoModel, duration: todo.reduce((n, s) => n + s.duration, 0) })) as { model: string; estimate?: { amount: number; currency: string }; spentToday: number; dailyLimit: number; needsConfirm: boolean };
			if (q.needsConfirm) {
				if (!tctx.hasUI) throw new Error("生成视频需要确认费用，无人值守的运行不能做这件事");
				const cost = q.estimate ? `约 ${q.estimate.amount} ${q.estimate.currency}` : "费用未知";
				if (!(await tctx.ui.confirm("生成视频？", `${todo.length} 个镜头，共 ${todo.reduce((n, s) => n + s.duration, 0)} 秒，模型 ${q.model}，${cost}。今天已用 ${q.spentToday}${q.dailyLimit ? `，上限 ${q.dailyLimit}` : ""}。`))) return reply("用户没有同意生成视频。");
			}
			const { done, failed } = await wait(todo.map((s) => enqueue(w.workspace, w.work.name, "video.shot", { shotId: s.id, number: s.number, confirmed: true })), signal);
			return reply(`${notes.length ? `${notes.join("；")}。` : ""}视频完成 ${done.filter((j) => j.status === "done").length}/${todo.length}${failed.length ? `\n失败：${failed.join("；")}` : ""}`);
		},
	});

	ctx.tools.register({
		name: "video_compose",
		label: "合成视频",
		description: "Make speech for the dialogue, then join the shots (video, or first frame held still) with the speech into one MP4 with a subtitle track, under video/export/. Needs ffmpeg.",
		parameters: Type.Object({ work: Type.String() }),
		async execute(_id, p, signal, _u, tctx) {
			const w = await resolveWork(tctx.cwd, p.work);
			if (!(await hasFfmpeg())) throw new Error("没有找到 ffmpeg，请先安装并加入 PATH");
			const v = await loadVideo(w.dir);
			const voiced = v.shots.filter((s) => s.dialogue.length && !s.audioPath);
			const notes: string[] = [];
			if (v.voice.engine !== "off" && voiced.length) {
				const { failed } = await wait(voiced.map((s) => enqueue(w.workspace, w.work.name, "video.voice", { shotId: s.id, number: s.number })), signal);
				if (failed.length) notes.push(`配音失败（这些镜头会没有声音）：${failed.join("；")}`);
			}
			const { done, failed } = await wait([enqueue(w.workspace, w.work.name, "video.compose", {})], signal);
			if (failed.length) throw new Error(failed.join("；"));
			const o = done[0]!.output as { path: string; srt?: string; seconds: number; missing: number[] };
			return reply(`成片：${o.path}（${o.seconds} 秒）${o.srt ? `\n字幕：${o.srt}` : ""}${o.missing.length ? `\n镜头 ${o.missing.join("、")} 还没有画面，已跳过` : ""}${notes.length ? `\n${notes.join("\n")}` : ""}`);
		},
	});
}
