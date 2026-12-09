import { join } from "node:path";
import { EDGE_VOICES, edgeSynthesize, synthesize, transcribe } from "@bambao/gateway";
import { createJsonStore, definePlugin } from "@bambao/plugin-sdk";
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
			return { ...s, configured: s.engine === "browser" || gatewayReady };
		};

		ctx.rpc("state", state);

		ctx.rpc("configure", async (p): Promise<VoiceState> => {
			const gatewayId = typeof p.gatewayId === "string" ? p.gatewayId : "";
			const model = typeof p.model === "string" ? p.model.trim() : "";
			const engine = p.engine === "browser" || p.engine === "gateway" ? p.engine : gatewayId ? "gateway" : "browser";
			const language = typeof p.language === "string" ? p.language.trim().toLowerCase() : "";
			if (gatewayId) pickGateway(ctx.gateways(), gatewayId);
			if (language && !/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(language)) throw new Error("语言应为 zh、en 这样的代码，或留空自动识别");
			await store.update(() => ({ engine, gatewayId, model, language }));
			return state();
		});

		ctx.rpc("transcribe", async (p): Promise<{ text: string }> => {
			const s = await read();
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
			return { ...s, configured: Boolean(s.gatewayId && s.model && s.voice && ctx.gateways().some((g) => g.id === s.gatewayId && g.enabled !== false)), edgeVoices: EDGE_VOICES };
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
