// Voice wake-up for the desktop pet. The microphone is read locally; a block of audio only counts as speech when it is loud
// enough, and only those short clips go to the speech-recognition gateway (voice plugin, `transcribe`). If a clip starts with
// her name, the rest is the request; if it is only her name, the next clip is.
import { useEffect, useRef } from "react";
import type { BambaoClient } from "./client.ts";
import { isSpeaking } from "./petVoice.ts";
import { encodeWav, resample } from "./voice.ts";

const WAV_RATE = 16000;
/** RMS (0..1) above which a block of audio counts as speech. */
const VOICE_RMS = 0.02;
/** A clip ends after this long without speech. */
const END_SILENCE_MS = 700;
const MIN_CLIP_S = 0.5;
const MAX_CLIP_S = 8;
/** Blocks kept from before the first loud one, so the first syllable is not cut off. */
const PRE_ROLL = 3;
/** After her name alone, how long the next clip counts as the request. */
const COMMAND_WINDOW_MS = 8000;
const FAIL_PAUSE_MS = 5 * 60_000;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Names a recogniser tends to produce for her name. */
export function wakeAliases(word: string): string[] {
	const w = word.trim();
	const out = new Set<string>();
	if (w) out.add(w);
	if (w === "八宝") for (const a of ["巴宝", "八保", "巴保", "八包", "巴包"]) out.add(a);
	for (const a of ["bambao", "bamboo"]) if (!w || /bambao/i.test(w) || w === "八宝") out.add(a);
	return [...out];
}

/** Does the text start a request to her? `rest` is what follows her name. */
export function matchWake(text: string, word: string): { hit: boolean; rest: string } {
	const names = wakeAliases(word);
	if (!names.length) return { hit: false, rest: "" };
	// her name has to be at the start (a few filler words may come first), not anywhere in a sentence about her
	const re = new RegExp(`^(?:[\\s,，。.!！?？、~]|嘿|喂|哎|你好|hey|hi|ok|okay)*(?:${names.map(escapeRe).join("|")})`, "i");
	const m = re.exec(text.trim());
	if (!m) return { hit: false, rest: "" };
	return { hit: true, rest: text.trim().slice(m[0].length).replace(/^[\s,，。.!！?？、:：~]+/, "") };
}

function concat(chunks: Float32Array[]): Float32Array {
	const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
	let at = 0;
	for (const c of chunks) {
		out.set(c, at);
		at += c.length;
	}
	return out;
}

async function toBase64(blob: Blob): Promise<string> {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

export type WakeStatus = "off" | "listening" | "denied" | "paused";

interface Options {
	enabled: boolean;
	word: string;
	client: BambaoClient | null;
	/** Her name was heard on its own: show that she is listening. */
	onWake: () => void;
	/** A request was heard, with or without her name in front. */
	onCommand: (text: string) => void;
	onStatus?: (s: WakeStatus) => void;
}

/** Listens for her name while `enabled`. Everything is released when it turns off or the window closes. */
export function useWake(opts: Options) {
	const ref = useRef(opts);
	ref.current = opts;
	const { enabled, client } = opts;

	useEffect(() => {
		if (!enabled || !client) return;
		let dead = false;
		let media: MediaStream | undefined;
		let ac: AudioContext | undefined;
		const status = (s: WakeStatus) => ref.current.onStatus?.(s);

		void (async () => {
			try {
				media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
			} catch {
				return status("denied");
			}
			if (dead) return media.getTracks().forEach((t) => t.stop());
			const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
			const ctx = new Ctor();
			ac = ctx;
			void ctx.resume().catch(() => undefined);
			const source = ctx.createMediaStreamSource(media);
			const node = ctx.createScriptProcessor(4096, 1, 1);

			let pre: Float32Array[] = [];
			let seg: Float32Array[] = [];
			let inSeg = false;
			let segStart = 0;
			let lastVoice = 0;
			let busy = false;
			let fails = 0;
			let pausedUntil = 0;
			let awaitingUntil = 0;

			const handle = async (chunks: Float32Array[], rate: number) => {
				const samples = concat(chunks);
				if (samples.length / rate < MIN_CLIP_S || busy) return;
				busy = true;
				try {
					const wav = encodeWav(resample(samples, rate, WAV_RATE), WAV_RATE);
					const res = (await client.rpc("plugin.call", { plugin: "voice", method: "transcribe", params: { audio: await toBase64(wav), mimeType: "audio/wav", engine: "local" } })) as { text?: string };
					fails = 0;
					if (dead) return;
					const text = (res.text ?? "").trim();
					if (!text) return;
					const o = ref.current;
					if (awaitingUntil > Date.now()) {
						awaitingUntil = 0;
						return o.onCommand(text);
					}
					const m = matchWake(text, o.word);
					if (!m.hit) return;
					if (m.rest.length >= 2) return o.onCommand(m.rest);
					awaitingUntil = Date.now() + COMMAND_WINDOW_MS;
					o.onWake();
				} catch (e) {
					// Silence and noise come back as "nothing recognised": that is not a broken setup.
					const msg = e instanceof Error ? e.message : String(e);
					if (/没有识别|太短|nothing|too short/i.test(msg)) return;
					if (++fails >= 3) {
						fails = 0;
						pausedUntil = Date.now() + FAIL_PAUSE_MS;
						status("paused");
						setTimeout(() => !dead && status("listening"), FAIL_PAUSE_MS);
					}
				} finally {
					busy = false;
				}
			};

			node.onaudioprocess = (e) => {
				const now = Date.now();
				// not while she is talking (she would hear herself) or while recognition keeps failing
				if (isSpeaking() || now < pausedUntil) {
					pre = [];
					seg = [];
					inSeg = false;
					return;
				}
				const block = new Float32Array(e.inputBuffer.getChannelData(0));
				let sum = 0;
				for (let i = 0; i < block.length; i++) sum += (block[i] ?? 0) ** 2;
				const loud = Math.sqrt(sum / block.length) > VOICE_RMS;
				if (!inSeg) {
					if (!loud) {
						pre.push(block);
						if (pre.length > PRE_ROLL) pre.shift();
						return;
					}
					inSeg = true;
					segStart = now;
					seg = pre;
					pre = [];
				}
				if (loud) lastVoice = now;
				seg.push(block);
				if (now - lastVoice >= END_SILENCE_MS || now - segStart >= MAX_CLIP_S * 1000) {
					const done = seg;
					seg = [];
					inSeg = false;
					void handle(done, ctx.sampleRate);
				}
			};
			source.connect(node);
			node.connect(ctx.destination); // silent output; keeps the node running
			status("listening");
		})();

		return () => {
			dead = true;
			for (const t of media?.getTracks() ?? []) t.stop();
			void ac?.close().catch(() => undefined);
			status("off");
		};
	}, [enabled, client]);
}
