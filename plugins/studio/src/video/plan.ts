import { objectsOf, parseJson, str } from "../novel/json.ts";
import { type CastMember, type Scene, type VideoShot, newId, renumber, updateVideo } from "./model.ts";

/** Shot movements the video models understand. */
export const CAMERAS = [
	"固定镜头",
	"推镜头",
	"拉镜头",
	"向左平移",
	"向右平移",
	"向上摇镜",
	"向下摇镜",
	"跟踪镜头",
	"环绕镜头",
	"手持晃动",
	"升降镜头",
	"主观视角",
	"越肩镜头",
	"俯拍",
	"仰拍",
	"慢动作",
	"变焦推近",
	"变焦拉远",
] as const;

export const SHOT_TYPES = ["远景", "全景", "中景", "近景", "特写"] as const;

export const SCRIPT_SYSTEM = `你是短片编剧。把给定的故事改编成一个短片剧本。只输出 JSON，不要任何别的文字：
{"title": "片名", "script": "剧本正文：按场景分段，写清场景、人物的动作和对白，用口语，节奏紧凑", "scenes": [{"title": "场景名", "location": "地点", "time": "时间/光线", "atmosphere": "氛围"}], "cast": [{"name": "角色名", "appearance": "外貌：年龄、发型发色、五官、服装、标志性特征，60–120 字，只写看得见的"}]}
规则：成片时长要接近用户给的目标；只写能拍出来的内容，不写心理活动；对白每句不超过 20 字；角色不要太多。`;

export const SHOTS_SYSTEM = `你是短片分镜导演。把剧本拆成镜头表。只输出 JSON 数组，不要任何别的文字：
[{"scene": "所属场景名", "title": "镜头小标题", "shotType": "远景|全景|中景|近景|特写", "camera": "运镜，从给定词表里选一个", "action": "镜头里发生什么：人物位置、动作、表情、环境和光线，40–100 字，只写看得见的", "characters": ["出场角色名"], "dialogue": [{"speaker": "角色名", "text": "台词"}], "duration": 秒数}]
规则：
1. 每个镜头 3–10 秒；全部镜头的秒数加起来接近目标时长。
2. 景别和运镜要有变化，相邻镜头不要用同一种；重要的情绪用特写。
3. 一个镜头只做一件事；台词要在镜头时长里说得完（每秒约 4 个字）。
4. 镜头之间人物的位置、服装、场景要连得上。`;

export interface PlanDeps {
	dir: string;
	llm: (req: { system: string; prompt: string; signal?: AbortSignal }) => Promise<string>;
	signal?: AbortSignal;
}

/** Writes the script, scenes and cast from a story. Shots are cleared because they no longer match. */
export async function writeScript(d: PlanDeps, o: { text: string; seconds: number; guidance?: string; source?: { type: "chapter" | "text"; chapter?: number } }): Promise<{ scenes: number; cast: number }> {
	const raw = await d.llm({ system: SCRIPT_SYSTEM, prompt: `目标时长：约 ${o.seconds} 秒。${o.guidance ? `\n用户的要求：${o.guidance}` : ""}\n\n故事：\n${o.text}`, signal: d.signal });
	const j = parseJson<{ title?: unknown; script?: unknown; scenes?: unknown; cast?: unknown }>(raw);
	const script = str(j?.script, 12000);
	if (!j || !script) throw new Error("没有拿到剧本，请重试");
	const scenes: Scene[] = (Array.isArray(j.scenes) ? (j.scenes as Record<string, unknown>[]) : [])
		.map((s) => ({ id: newId(), title: str(s?.title, 60), location: str(s?.location, 80), time: str(s?.time, 40), atmosphere: str(s?.atmosphere, 80) }))
		.filter((s) => s.title);
	const cast: CastMember[] = (Array.isArray(j.cast) ? (j.cast as Record<string, unknown>[]) : []).map((c) => ({ name: str(c?.name, 40), appearance: str(c?.appearance, 600) })).filter((c) => c.name);
	await updateVideo(d.dir, (v) => {
		v.title = str(j.title, 80) || v.title;
		v.script = script;
		v.scenes = scenes;
		// A person the user already described keeps their own text.
		v.cast = [...v.cast, ...cast.filter((c) => !v.cast.some((k) => k.name === c.name))];
		v.targetSeconds = o.seconds;
		v.shots = [];
		v.output = undefined;
		if (o.source) v.source = o.source;
	});
	return { scenes: scenes.length, cast: cast.length };
}

/** Splits the script into shots. Existing pictures and videos are dropped with the old shots. */
export async function planShots(d: PlanDeps, o: { guidance?: string }): Promise<{ shots: number; seconds: number }> {
	let script = "";
	let target = 60;
	let castText = "";
	let sceneNames: string[] = [];
	await updateVideo(d.dir, (v) => {
		script = v.script;
		target = v.targetSeconds;
		castText = v.cast.map((c) => `- ${c.name}：${c.appearance}`).join("\n");
		sceneNames = v.scenes.map((s) => s.title);
	});
	if (!script.trim()) throw new Error("请先写剧本");
	const raw = await d.llm({
		system: SHOTS_SYSTEM,
		prompt: `目标总时长：${target} 秒（约 ${Math.max(3, Math.round(target / 6))} 个镜头）。\n运镜词表：${CAMERAS.join("、")}\n场景：${sceneNames.join("、") || "（见剧本）"}\n角色：\n${castText || "（见剧本）"}\n${o.guidance ? `用户的要求：${o.guidance}\n` : ""}\n剧本：\n${script}`,
		signal: d.signal,
	});
	const list = objectsOf<Record<string, unknown>>(raw, "shots");
	let total = 0;
	let count = 0;
	await updateVideo(d.dir, (v) => {
		const shots: VideoShot[] = [];
		for (const o2 of list) {
			const action = str(o2.action, 600);
			if (!action) continue;
			const cam = str(o2.camera, 20);
			const type = str(o2.shotType, 8);
			const secs = Number(o2.duration);
			const names = (Array.isArray(o2.characters) ? o2.characters : []).map((x) => str(x, 40)).filter(Boolean);
			for (const n of names) if (!v.cast.some((c) => c.name === n)) v.cast.push({ name: n, appearance: "" });
			shots.push({
				id: newId(),
				number: 0,
				sceneId: v.scenes.find((s) => s.title === str(o2.scene, 60))?.id,
				title: str(o2.title, 60),
				shotType: (SHOT_TYPES as readonly string[]).includes(type) ? type : "中景",
				camera: (CAMERAS as readonly string[]).includes(cam) ? cam : "固定镜头",
				action,
				characters: [...new Set(names)],
				dialogue: (Array.isArray(o2.dialogue) ? (o2.dialogue as Record<string, unknown>[]) : []).flatMap((x) => (str(x?.text, 120) ? [{ ...(str(x.speaker, 40) ? { speaker: str(x.speaker, 40) } : {}), text: str(x.text, 120) }] : [])),
				duration: Number.isFinite(secs) ? Math.max(3, Math.min(10, Math.round(secs))) : 5,
				frameStatus: "empty",
				videoStatus: "empty",
			});
		}
		if (!shots.length) throw new Error("没有拿到可用的镜头，请重试");
		v.shots = shots;
		renumber(v);
		v.output = undefined;
		total = shots.reduce((n, s) => n + s.duration, 0);
		count = shots.length;
	});
	return { shots: count, seconds: total };
}
