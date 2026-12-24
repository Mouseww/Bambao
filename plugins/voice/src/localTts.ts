// Local, offline speech output: the sherpa-onnx Node addon (the same runtime the local recogniser uses) with the
// MeloTTS Chinese+English VITS model. Both are installed on demand as desktop runtimes (runtimes.json).
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

/** Longest text spoken in one go. The audio travels as one base64 WebSocket frame, so a minute or so is the ceiling. */
export const LOCAL_TTS_MAX_CHARS = 400;
/** The model works at 44.1 kHz; halving it keeps a long answer small and loses nothing speech needs. */
const OUT_RATE_DIVISOR = 2;

interface TtsAudio {
	samples: Float32Array;
	sampleRate: number;
}
interface LocalTts {
	generateAsync(args: { text: string; enableExternalBuffer?: boolean; generationConfig: unknown }): Promise<TtsAudio>;
}
interface SherpaTtsModule {
	OfflineTts: { createAsync(config: unknown): Promise<LocalTts> };
	GenerationConfig: new (config: { sid: number; speed: number; silenceScale: number }) => unknown;
}

export interface LocalTtsPaths {
	pkg: string;
	dir: string;
	model: string;
	tokens: string;
	lexicon: string;
	/** Text normalisers (dates, numbers, phone numbers); only the ones the model ships are used. */
	rules: string[];
}

/** Where the installed runtimes are (the desktop shell puts their directories in the environment), or undefined while either is missing. */
export function localTtsPaths(env: Record<string, string | undefined> = process.env): LocalTtsPaths | undefined {
	const addon = env.SHERPA_ONNX_DIR;
	const dir = env.MELO_TTS_MODEL_DIR;
	if (!addon || !dir) return undefined;
	const paths = {
		pkg: join(addon, "node_modules", "sherpa-onnx-node", "package.json"),
		dir,
		model: join(dir, "model.onnx"),
		tokens: join(dir, "tokens.txt"),
		lexicon: join(dir, "lexicon.txt"),
		rules: ["date.fst", "number.fst", "phone.fst"].map((f) => join(dir, f)).filter((f) => existsSync(f)),
	};
	return existsSync(paths.pkg) && existsSync(paths.model) && existsSync(paths.tokens) && existsSync(paths.lexicon) ? paths : undefined;
}

/** The model's output peaks around 0.15 of full scale, which plays back as barely audible; lift it so the loudest point sits near `target`. */
export function normalizePeak(samples: Float32Array, target = 0.85, maxGain = 8): Float32Array {
	let peak = 0;
	for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i] ?? 0));
	// silence stays silence; a tiny peak is noise, not speech, so the gain is capped
	if (peak < 0.01) return samples;
	const gain = Math.min(maxGain, target / peak);
	const out = new Float32Array(samples.length);
	for (let i = 0; i < samples.length; i++) out[i] = (samples[i] ?? 0) * gain;
	return out;
}

/** Halves the sample rate by averaging neighbours, and encodes mono 16-bit PCM as a WAV file. */
export function encodeWav16(samples: Float32Array, sampleRate: number): { wav: Uint8Array; sampleRate: number } {
	const rate = Math.floor(sampleRate / OUT_RATE_DIVISOR);
	const frames = Math.floor(samples.length / OUT_RATE_DIVISOR);
	const out = new Uint8Array(44 + frames * 2);
	const v = new DataView(out.buffer);
	const tag = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
	tag(0, "RIFF");
	v.setUint32(4, 36 + frames * 2, true);
	tag(8, "WAVE");
	tag(12, "fmt ");
	v.setUint32(16, 16, true);
	v.setUint16(20, 1, true);
	v.setUint16(22, 1, true);
	v.setUint32(24, rate, true);
	v.setUint32(28, rate * 2, true);
	v.setUint16(32, 2, true);
	v.setUint16(34, 16, true);
	tag(36, "data");
	v.setUint32(40, frames * 2, true);
	for (let i = 0; i < frames; i++) {
		let sum = 0;
		for (let k = 0; k < OUT_RATE_DIVISOR; k++) sum += samples[i * OUT_RATE_DIVISOR + k] ?? 0;
		const s = Math.max(-1, Math.min(1, sum / OUT_RATE_DIVISOR));
		v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
	}
	return { wav: out, sampleRate: rate };
}

let cached: { key: string; engine: Promise<{ tts: LocalTts; mod: SherpaTtsModule }> } | undefined;
/** One synthesis at a time: the model is not hit concurrently, and a new line waits for the one before. */
let queue: Promise<unknown> = Promise.resolve();

function engine(paths: LocalTtsPaths): Promise<{ tts: LocalTts; mod: SherpaTtsModule }> {
	if (cached?.key === paths.model) return cached.engine;
	const created = (async () => {
		const mod = createRequire(paths.pkg)("sherpa-onnx-node") as SherpaTtsModule;
		// createAsync, never `new`: the constructor reads the model on the main thread and freezes the server for seconds
		const tts = await mod.OfflineTts.createAsync({
			model: { vits: { model: paths.model, tokens: paths.tokens, lexicon: paths.lexicon }, numThreads: 2, provider: "cpu", debug: false },
			maxNumSentences: 1,
			ruleFsts: paths.rules.join(","),
		});
		return { tts, mod };
	})();
	cached = { key: paths.model, engine: created };
	// A failed load must not be remembered, or a later install would never be picked up.
	created.catch(() => {
		if (cached?.engine === created) cached = undefined;
	});
	return created;
}

/** Loads the model in the background (takes a few seconds), so the first line spoken does not sit in silence. Never throws. */
export function warmLocalTts(paths: LocalTtsPaths | undefined): void {
	if (paths) void engine(paths).catch(() => {});
}

/** Speak `text` offline. Returns a WAV file. `speed` is 0.5..2, 1 is normal. */
export function synthesizeLocal(text: string, speed: number, paths: LocalTtsPaths | undefined): Promise<{ audio: Uint8Array; mimeType: string }> {
	if (!paths) return Promise.reject(new Error("本地语音合成还没有安装，请到 设置 → 八宝 → 语音朗读 点「安装」"));
	const input = text.replace(/\s+/g, " ").trim().slice(0, LOCAL_TTS_MAX_CHARS);
	if (!input) return Promise.reject(new Error("没有要朗读的文字"));
	const run = async () => {
		const { tts, mod } = await engine(paths);
		const generationConfig = new mod.GenerationConfig({ sid: 0, speed: Math.min(2, Math.max(0.5, speed || 1)), silenceScale: 0.2 });
		const audio = await tts.generateAsync({ text: input, enableExternalBuffer: false, generationConfig });
		if (!audio.samples.length) throw new Error("本地语音合成没有产生声音");
		return { audio: encodeWav16(normalizePeak(audio.samples), audio.sampleRate).wav, mimeType: "audio/wav" };
	};
	const result = queue.then(run, run);
	queue = result.catch(() => {});
	return result;
}
