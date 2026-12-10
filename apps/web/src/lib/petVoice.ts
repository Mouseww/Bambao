// How the pet talks out loud. Two voices: the webview's own (on Windows that is WebView2, Edge's engine, so the Edge
// "Online (Natural)" voices show up here when the system has them), or a gateway's text-to-speech API (voice plugin, `speak`).
import type { BambaoClient } from "./client.ts";

/**
 * `local`: an offline neural voice run by the server (needs the local speech runtimes). `edge`: Edge's online voices, straight from the
 * server (no gateway, no key). `api`: a gateway's speech API. `system`: the webview's own voices.
 */
export type TtsMode = "off" | "system" | "api" | "edge" | "local";

let audio: HTMLAudioElement | null = null;
let take = 0;
/** Ends the line being played, so whoever awaits `speak` is let go when it is cut off. */
let release: (() => void) | null = null;

const synth = () => (typeof speechSynthesis === "undefined" ? null : speechSynthesis);

/** True while she is talking: the wake-word listener must not hear her own voice. */
export const isSpeaking = () => Boolean(audio && !audio.paused && !audio.ended) || Boolean(synth()?.speaking);

export function stopSpeaking() {
	take++;
	if (audio) {
		audio.pause();
		audio = null;
	}
	synth()?.cancel();
	const r = release;
	release = null;
	r?.();
}

/** The voices the webview offers, once the list has loaded (it fills in a moment after start). */
export function listVoices(): Promise<SpeechSynthesisVoice[]> {
	const s = synth();
	if (!s) return Promise.resolve([]);
	const now = s.getVoices();
	if (now.length) return Promise.resolve(now);
	return new Promise((resolve) => {
		const done = () => resolve(s.getVoices());
		s.addEventListener("voiceschanged", done, { once: true });
		setTimeout(done, 1500);
	});
}

/** Plain text for the ear: no markdown marks, links or code. */
export function speakable(text: string, max = 300): string {
	return text
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/`([^`]*)`/g, "$1")
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/https?:\/\/\S+/g, " ")
		.replace(/[*_#>~|]/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, max);
}

async function speakSystem(text: string, voiceName: string, id: number): Promise<void> {
	const s = synth();
	if (!s) throw new Error("no speechSynthesis");
	const voices = await listVoices();
	if (id !== take) return;
	const zh = /[\u4e00-\u9fff]/.test(text);
	const voice =
		voices.find((v) => v.name === voiceName) ??
		// no choice made: prefer a natural (Edge online) voice in the language of the text
		voices.find((v) => v.lang.toLowerCase().startsWith(zh ? "zh" : "en") && /natural|online/i.test(v.name)) ??
		voices.find((v) => v.lang.toLowerCase().startsWith(zh ? "zh" : "en"));
	const u = new SpeechSynthesisUtterance(text);
	if (voice) {
		u.voice = voice;
		u.lang = voice.lang;
	} else u.lang = zh ? "zh-CN" : "en-US";
	s.cancel();
	await new Promise<void>((resolve, reject) => {
		u.onend = () => resolve();
		u.onerror = (e) => (e.error === "canceled" || e.error === "interrupted" ? resolve() : reject(new Error(e.error)));
		s.speak(u);
	});
}

async function speakRemote(client: BambaoClient, text: string, id: number, engine: "edge" | "gateway" | "local"): Promise<void> {
	const r = (await client.rpc("plugin.call", { plugin: "voice", method: "speak", params: { text, engine } })) as { audio: string; mimeType: string };
	if (id !== take) return;
	const el = new Audio(`data:${r.mimeType};base64,${r.audio}`);
	audio = el;
	await new Promise<void>((resolve, reject) => {
		release = resolve;
		el.onended = () => resolve();
		el.onerror = () => reject(new Error("playback failed"));
		el.play().catch(reject);
	});
	if (audio === el) audio = null;
}

/**
 * Say it. A new line cuts off the one before. When the server-side voice fails (not set up, not installed, offline) the webview's
 * voice takes over, so she is never silent just because one path broke; `onFallback` is told why, so a settings page can say so. Never throws.
 */
export async function speak(
	text: string,
	o: {
		mode: TtsMode;
		voice: string;
		client: BambaoClient | null;
		/** Longest text to read; the pet's bubbles are short, a chat answer can be longer. */
		max?: number;
		/** The chosen voice could not speak and the system voice is used instead. */
		onFallback?: (reason: string) => void;
	},
): Promise<void> {
	const line = speakable(text, o.max);
	if (o.mode === "off" || !line) return;
	stopSpeaking();
	const id = ++take;
	try {
		if ((o.mode === "api" || o.mode === "edge" || o.mode === "local") && o.client) {
			try {
				return await speakRemote(o.client, line, id, o.mode === "edge" ? "edge" : o.mode === "local" ? "local" : "gateway");
			} catch (err) {
				if (id !== take) return;
				o.onFallback?.(err instanceof Error ? err.message : String(err));
			}
		}
		await speakSystem(line, o.voice, id);
	} catch {
		/* no voice available: stay quiet, the bubble is still there */
	}
}
