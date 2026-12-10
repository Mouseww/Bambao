import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { EDGE_VOICES, edgeSynthesize, synthesize, transcribe } from "@bambao/gateway";
import { createJsonStore, definePlugin } from "@bambao/plugin-sdk";
import { localTtsPaths, synthesizeLocal, warmLocalTts } from "./localTts.ts";
import type { GatewayConfig, VoiceSettings, VoiceState } from "@bambao/protocol";

/** Longest recording accepted: about two minutes of compressed speech, well under the WebSocket frame cap. */
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const MIN_AUDIO_BYTES = 800;
const EMPTY: VoiceSettings = { engine: "browser", gatewayId: "", model: "", language: "" };
const AUDIO_TYPES = /^audio\/(webm|ogg|mp4|mpeg|wav|x-wav|flac)$/;

export function decodeAudio(base64: unknown): Uint8Array {
	if (typeof base64 !== "string" || !base64) throw new Error("没有收到录音");
	// Reject before decoding: base64 inflates by a third.
	if (base64.length > Math.ceil((MAX_AUDIO_BYTES * 4) / 3) + 8) throw new Error("录音太长，请分段说话（单次上限约 2 分钟）");
	const bytes = Buffer.from(base64, "base64");
	if (bytes.length < MIN_AUDIO_BYTES) throw new Error("录音太短，没有识别到内容");
	return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
}

export function checkMime(mime: unknown): string {
	const base = typeof mime === "string" ? (mime.split(";")[0] ?? "").trim().toLowerCase() : "";
	if (!AUDIO_TYPES.test(base)) throw new Error(`不支持的音频格式：${String(mime)}`);
	return typeof mime === "string" ? mime : base;
}

export function pickGateway(gateways: GatewayConfig[], id: string): GatewayConfig {
	const g = gateways.find((x) => x.id === id);
	if (!g) throw new Error("语音识别使用的网关不存在，请在 设置 → 语音 中重新选择");
	if (g.enabled === false) throw new Error(`网关「${g.name}」已停用`);
	return g;
}

// ---- local engine: the sherpa-onnx Node addon and the SenseVoice model, both installed on demand as desktop runtimes (runtimes.json) ----

interface LocalStream {
	acceptWaveform(wave: { sampleRate: number; samples: Float32Array }): void;
}
interface LocalRecognizer {
	createStream(): LocalStream;
	decodeAsync(stream: LocalStream): Promise<unknown>;
	getResult(stream: LocalStream): { text?: string };
}
interface SherpaModule {
	OfflineRecognizer: { createAsync(config: unknown): Promise<LocalRecognizer> };
}

export interface LocalPaths {
	pkg: string;
	onnx: string;
	tokens: string;
}

/** Where the installed runtimes are (the desktop shell puts their directories in the environment), or undefined while either is missing. */
export function localPaths(env: Record<string, string | undefined> = process.env): LocalPaths | undefined {
	const addon = env.SHERPA_ONNX_DIR;
	const model = env.SENSEVOICE_MODEL_DIR;
	if (!addon || !model) return undefined;
	const paths = { pkg: join(addon, "node_modules", "sherpa-onnx-node", "package.json"), onnx: join(model, "model.int8.onnx"), tokens: join(model, "tokens.txt") };
	return existsSync(paths.pkg) && existsSync(paths.onnx) && existsSync(paths.tokens) ? paths : undefined;
}

/** Reads the 16-bit PCM WAV the web client records (mono, 16 kHz); extra channels are averaged. */
export function decodeWav16(bytes: Uint8Array): { sampleRate: number; samples: Float32Array } {
	const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const tag = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
	if (bytes.length < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("本地识别只支持 WAV 录音");
	let rate = 0;
	let channels = 0;
	let at = 12;
	while (at + 8 <= bytes.length) {
		const id = tag(at);
		const size = v.getUint32(at + 4, true);
		if (id === "fmt " && at + 24 <= bytes.length) {
			if (v.getUint16(at + 8, true) !== 1 || v.getUint16(at + 22, true) !== 16) throw new Error("本地识别只支持 16 位 PCM 的 WAV");
			channels = v.getUint16(at + 10, true);
			rate = v.getUint32(at + 12, true);
		} else if (id === "data") {
			if (!rate || !channels) throw new Error("WAV 文件缺少格式信息");
			const len = Math.min(size, bytes.length - (at + 8));
			const frames = Math.floor(len / (2 * channels));
			const samples = new Float32Array(frames);
			for (let i = 0; i < frames; i++) {
				let sum = 0;
				for (let c = 0; c < channels; c++) sum += v.getInt16(at + 8 + (i * channels + c) * 2, true);
				samples[i] = sum / channels / 32768;
			}
			return { sampleRate: rate, samples };
		}
		at += 8 + size + (size % 2);
	}
	throw new Error("WAV 文件里没有音频数据");
}

/** SenseVoice's own language codes; anything else is left to its detector. */
const LOCAL_LANGS = new Set(["zh", "en", "ja", "ko", "yue"]);

let cached: { key: string; recognizer: Promise<LocalRecognizer> } | undefined;
/** One recognition at a time: a live draft and the final pass never overlap, and the model is not hit concurrently. */
let queue: Promise<unknown> = Promise.resolve();

function localRecognizer(paths: LocalPaths, language: string): Promise<LocalRecognizer> {
	const lang = LOCAL_LANGS.has(language.split("-")[0] ?? "") ? language.split("-")[0] ?? "" : "";
	const key = `${paths.onnx}|${lang}`;
	if (cached?.key === key) return cached.recognizer;
	const { OfflineRecognizer } = createRequire(paths.pkg)("sherpa-onnx-node") as SherpaModule;
	const recognizer = OfflineRecognizer.createAsync({
		featConfig: { sampleRate: 16000, featureDim: 80 },
		modelConfig: { senseVoice: { model: paths.onnx, language: lang, useInverseTextNormalization: 1 }, tokens: paths.tokens, numThreads: 2, provider: "cpu", debug: 0 },
	});
	cached = { key, recognizer };
	// A failed load must not be remembered, or a later install would never be picked up.
	recognizer.catch(() => {
		if (cached?.recognizer === recognizer) cached = undefined;
	});
	return recognizer;
}

export function transcribeLocal(audio: Uint8Array, language: string, paths: LocalPaths | undefined): Promise<string> {
	if (!paths) return Promise.reject(new Error("本地识别引擎还没有安装，请到 设置 → 语音 点「安装」"));
	const run = async () => {
		const wave = decodeWav16(audio);
		const recognizer = await localRecognizer(paths, language);
		const stream = recognizer.createStream();
		stream.acceptWaveform(wave);
		await recognizer.decodeAsync(stream);
		return (recognizer.getResult(stream).text ?? "").replace(/<\|[^|]*\|>/g, "").trim();
	};
	const result = queue.then(run, run);
	queue = result.catch(() => {});
	return result;
}

export default definePlugin({
	name: "voice",
	version: "0.1.0",
	optional: true,
	setup(ctx) {
		const store = createJsonStore<VoiceSettings>(join(ctx.dataDir, "voice.json"), () => ({ ...EMPTY }));
		const read = async (): Promise<VoiceSettings> => {
			const saved: Partial<VoiceSettings> = await store.read();
			// Settings saved before engines existed: keep using the gateway they chose.
			const engine = saved.engine ?? (saved.gatewayId ? "gateway" : "browser");
			return { ...EMPTY, ...saved, engine };
		};
		const state = async (): Promise<VoiceState> => {
			const s = await read();
			const gatewayReady = Boolean(s.gatewayId && s.model && ctx.gateways().some((g) => g.id === s.gatewayId && g.enabled !== false));
			const localReady = localPaths() !== undefined;
			return { ...s, localReady, configured: s.engine === "browser" || (s.engine === "local" ? localReady : gatewayReady) };
		};

		ctx.rpc("state", state);

		ctx.rpc("configure", async (p): Promise<VoiceState> => {
			const gatewayId = typeof p.gatewayId === "string" ? p.gatewayId : "";
			const model = typeof p.model === "string" ? p.model.trim() : "";
			const engine = p.engine === "browser" || p.engine === "gateway" || p.engine === "local" ? p.engine : gatewayId ? "gateway" : "browser";
			const language = typeof p.language === "string" ? p.language.trim().toLowerCase() : "";
			if (gatewayId) pickGateway(ctx.gateways(), gatewayId);
			if (language && !/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(language)) throw new Error("语言应为 zh、en 这样的代码，或留空自动识别");
			await store.update(() => ({ engine, gatewayId, model, language }));
			return state();
		});

		ctx.rpc("transcribe", async (p): Promise<{ text: string }> => {
			const s = await read();
			// `engine: "local"` lets a client whose own recogniser is unusable (a browser without a speech service) use the local one
			// without changing the saved setting; it still needs the local engine installed.
			if (s.engine === "local" || (p.engine === "local" && localPaths())) {
				const audio = decodeAudio(p.audio);
				checkMime(p.mimeType);
				const text = await transcribeLocal(audio, s.language, localPaths());
				if (!text) throw new Error("没有识别到语音内容");
				return { text };
			}
			if (!s.gatewayId || !s.model) throw new Error("尚未配置语音识别，请先到 设置 → 语音 选择网关和模型");
			const gateway = pickGateway(ctx.gateways(), s.gatewayId);
			const audio = decodeAudio(p.audio);
			const mime = checkMime(p.mimeType);
			const text = await transcribe(gateway, s.model, audio, mime, { language: s.language || undefined, signal: AbortSignal.timeout(60_000) });
			if (!text) throw new Error("没有识别到语音内容");
			return { text };
		});

		// ---- speech output: an OpenAI-compatible /audio/speech gateway (the desktop pet can also use the webview's own voices) ----
		interface TtsSettings {
			gatewayId: string;
			model: string;
			voice: string;
			speed: number;
			/** Edge online voice (direct, no gateway); empty picks one for the language of the text. */
			edgeVoice: string;
			edgeRate: number;
		}
		const EMPTY_TTS: TtsSettings = { gatewayId: "", model: "", voice: "", speed: 1, edgeVoice: "", edgeRate: 1 };
		const EDGE_VOICE_RE = /^[a-z]{2,3}-[A-Za-z]{2,4}-[A-Za-z0-9]+Neural$/;
		const ttsStore = createJsonStore<TtsSettings>(join(ctx.dataDir, "tts.json"), () => ({ ...EMPTY_TTS }));
		const readTts = async (): Promise<TtsSettings> => ({ ...EMPTY_TTS, ...(await ttsStore.read()) });
		const ttsState = async () => {
			const s = await readTts();
			// the settings page asks for this state: load the voice model now so the first "试听" answers at once
			warmLocalTts(localTtsPaths());
			return {
				...s,
				configured: Boolean(s.gatewayId && s.model && s.voice && ctx.gateways().some((g) => g.id === s.gatewayId && g.enabled !== false)),
				edgeVoices: EDGE_VOICES,
				localReady: localTtsPaths() !== undefined,
			};
		};
		ctx.rpc("tts.state", ttsState);
		// Only the fields that are sent change, so picking an Edge voice leaves the gateway setup alone (and the other way round).
		ctx.rpc("tts.configure", async (p) => {
			const cur = await readTts();
			const next = { ...cur };
			if (typeof p.gatewayId === "string") {
				if (p.gatewayId) pickGateway(ctx.gateways(), p.gatewayId);
				next.gatewayId = p.gatewayId;
			}
			if (typeof p.model === "string") next.model = p.model.trim().slice(0, 80);
			if (typeof p.voice === "string") next.voice = p.voice.trim().slice(0, 80);
			if (p.speed !== undefined) next.speed = Math.min(2, Math.max(0.5, Number(p.speed) || 1));
			if (typeof p.edgeVoice === "string") {
				const v = p.edgeVoice.trim();
				if (v && !EDGE_VOICE_RE.test(v)) throw new Error(`不是有效的 Edge 语音名：${v}`);
				next.edgeVoice = v;
			}
			if (p.edgeRate !== undefined) next.edgeRate = Math.min(2, Math.max(0.5, Number(p.edgeRate) || 1));
			await ttsStore.update(() => next);
			return ttsState();
		});
		// `engine: "edge"` speaks directly with an Edge online voice (no setup); anything else uses the configured gateway.
		ctx.rpc("speak", async (p): Promise<{ audio: string; mimeType: string }> => {
			const s = await readTts();
			const text = String(p.text ?? "").replace(/\s+/g, " ").trim().slice(0, 1500);
			if (!text) throw new Error("没有要朗读的文字");
			if (p.engine === "local") {
				const out = await synthesizeLocal(text, s.speed, localTtsPaths());
				return { audio: Buffer.from(out.audio).toString("base64"), mimeType: out.mimeType };
			}
			if (p.engine === "edge") {
				const out = await edgeSynthesize(text, { voice: s.edgeVoice, rate: s.edgeRate, signal: AbortSignal.timeout(20_000) });
				return { audio: Buffer.from(out.audio).toString("base64"), mimeType: out.mimeType };
			}
			if (!s.gatewayId || !s.model || !s.voice) throw new Error("尚未配置语音合成，请先选择网关、模型和音色");
			const out = await synthesize(pickGateway(ctx.gateways(), s.gatewayId), s.model, s.voice, text, { speed: s.speed, signal: AbortSignal.timeout(30_000) });
			return { audio: Buffer.from(out.audio).toString("base64"), mimeType: out.mimeType };
		});
	},
});
