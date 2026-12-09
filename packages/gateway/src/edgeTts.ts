// Text to speech through Edge's "read aloud" service (the one behind the browser's online natural voices). No API key and
// no gateway: it is an unofficial endpoint that Microsoft can change or block, so callers keep a fallback.
import { createHash, randomUUID } from "node:crypto";

const TRUSTED_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const CHROME_VERSION = "130.0.2849.68";
const ENDPOINT = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1";
/** Seconds between 1601-01-01 (Windows file time) and 1970-01-01. */
const WIN_EPOCH_S = 11_644_473_600;

/** A few good voices, by language. Any `xx-XX-NameNeural` voice Edge offers is accepted. */
export const EDGE_VOICES: { id: string; label: string; lang: string }[] = [
	{ id: "zh-CN-XiaoxiaoNeural", label: "晓晓（女，温暖）", lang: "zh-CN" },
	{ id: "zh-CN-XiaoyiNeural", label: "晓伊（女，活泼）", lang: "zh-CN" },
	{ id: "zh-CN-YunxiNeural", label: "云希（男，阳光）", lang: "zh-CN" },
	{ id: "zh-CN-YunjianNeural", label: "云健（男，沉稳）", lang: "zh-CN" },
	{ id: "zh-CN-YunyangNeural", label: "云扬（男，播音）", lang: "zh-CN" },
	{ id: "en-US-AriaNeural", label: "Aria (F)", lang: "en-US" },
	{ id: "en-US-GuyNeural", label: "Guy (M)", lang: "en-US" },
	{ id: "en-GB-SoniaNeural", label: "Sonia (F, UK)", lang: "en-GB" },
];

export const DEFAULT_EDGE_VOICE_ZH = "zh-CN-XiaoxiaoNeural";
export const DEFAULT_EDGE_VOICE_EN = "en-US-AriaNeural";

const VOICE_RE = /^[a-z]{2,3}-[A-Za-z]{2,4}-[A-Za-z0-9]+Neural$/;

/** The voice to use when none is chosen: Chinese text gets a Chinese voice. */
export function defaultEdgeVoice(text: string): string {
	return /[\u4e00-\u9fff]/.test(text) ? DEFAULT_EDGE_VOICE_ZH : DEFAULT_EDGE_VOICE_EN;
}

/** The anti-abuse token the service checks: a SHA-256 over the current time (rounded to 5 minutes, in Windows ticks) and a fixed key. */
export function secMsGec(nowMs: number = Date.now()): string {
	let s = Math.floor(nowMs / 1000) + WIN_EPOCH_S;
	s -= s % 300;
	const ticks = BigInt(s) * 10_000_000n;
	return createHash("sha256").update(`${ticks}${TRUSTED_TOKEN}`, "ascii").digest("hex").toUpperCase();
}

export function escapeXml(s: string): string {
	return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** Rate as the service wants it: 1 is normal, 1.25 is "+25%". */
function ratePercent(rate: number | undefined): string {
	const pct = Math.round(((rate && Number.isFinite(rate) ? Math.min(2, Math.max(0.5, rate)) : 1) - 1) * 100);
	return `${pct >= 0 ? "+" : ""}${pct}%`;
}

export function buildSsml(text: string, voice: string, rate?: number): string {
	if (!VOICE_RE.test(voice)) throw new Error(`不是有效的 Edge 语音名：${voice}`);
	const lang = voice.split("-").slice(0, 2).join("-");
	return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'><voice name='${voice}'><prosody pitch='+0Hz' rate='${ratePercent(rate)}' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;
}

export type EdgeFrame = { kind: "audio"; data: Uint8Array } | { kind: "end" } | { kind: "other" };

/** A frame from the service: text frames carry control paths (`turn.end`), binary frames a header, then MP3 bytes. */
export function parseFrame(data: Uint8Array, isBinary: boolean): EdgeFrame {
	const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
	if (!isBinary) return /Path:turn\.end/.test(buf.toString("utf8")) ? { kind: "end" } : { kind: "other" };
	if (buf.length < 2) return { kind: "other" };
	const headerLen = buf.readUInt16BE(0);
	if (2 + headerLen > buf.length) return { kind: "other" };
	if (!/Path:audio/.test(buf.subarray(2, 2 + headerLen).toString("utf8"))) return { kind: "other" };
	const body = buf.subarray(2 + headerLen);
	return body.length ? { kind: "audio", data: new Uint8Array(body) } : { kind: "other" };
}

export interface EdgeSynthesizeOptions {
	/** Edge voice name, like `zh-CN-XiaoxiaoNeural`; empty picks one for the language of the text. */
	voice?: string;
	/** 0.5..2, 1 is normal. */
	rate?: number;
	signal?: AbortSignal;
	timeoutMs?: number;
}

/** Speak `text` with an Edge online voice. Returns MP3 bytes. */
export async function edgeSynthesize(text: string, options: EdgeSynthesizeOptions = {}): Promise<{ audio: Uint8Array; mimeType: string }> {
	const input = text.replace(/\s+/g, " ").trim();
	if (!input) throw new Error("没有要朗读的文字");
	const voice = options.voice?.trim() || defaultEdgeVoice(input);
	const ssml = buildSsml(input, voice, options.rate);
	const { default: WebSocket } = await import("ws");

	const url = `${ENDPOINT}?TrustedClientToken=${TRUSTED_TOKEN}&ConnectionId=${randomUUID().replace(/-/g, "")}&Sec-MS-GEC=${secMsGec()}&Sec-MS-GEC-Version=1-${CHROME_VERSION}`;
	return new Promise((resolve, reject) => {
		const chunks: Uint8Array[] = [];
		let settled = false;
		const ws = new WebSocket(url, {
			headers: {
				Pragma: "no-cache",
				"Cache-Control": "no-cache",
				Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
				"User-Agent": `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VERSION.split(".")[0]}.0.0.0 Safari/537.36 Edg/${CHROME_VERSION.split(".")[0]}.0.0.0`,
				"Accept-Language": "en-US,en;q=0.9",
			},
		});
		const finish = (err?: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", onAbort);
			try {
				ws.close();
			} catch {
				/* already closed */
			}
			if (err) return reject(err);
			const total = chunks.reduce((n, c) => n + c.length, 0);
			if (!total) return reject(new Error("Edge 语音没有返回音频"));
			const audio = new Uint8Array(total);
			let at = 0;
			for (const c of chunks) {
				audio.set(c, at);
				at += c.length;
			}
			resolve({ audio, mimeType: "audio/mpeg" });
		};
		const timer = setTimeout(() => finish(new Error("Edge 语音超时")), options.timeoutMs ?? 15_000);
		const onAbort = () => finish(new Error("已取消"));
		if (options.signal?.aborted) return onAbort();
		options.signal?.addEventListener("abort", onAbort, { once: true });

		ws.on("open", () => {
			const stamp = new Date().toUTCString().replace("GMT", "GMT+0000 (Coordinated Universal Time)");
			ws.send(`X-Timestamp:${stamp}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n`);
			ws.send(`X-RequestId:${randomUUID().replace(/-/g, "")}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${stamp}Z\r\nPath:ssml\r\n\r\n${ssml}`);
		});
		ws.on("message", (data: Buffer, isBinary: boolean) => {
			const f = parseFrame(data, isBinary);
			if (f.kind === "audio") chunks.push(f.data);
			else if (f.kind === "end") finish();
		});
		ws.on("unexpected-response", (_req, res) => {
			finish(new Error(res.statusCode === 403 ? "Edge 语音拒绝了请求（403）：可能是本机时间不准，或服务已变更" : `Edge 语音连接失败（${res.statusCode}）`));
		});
		ws.on("error", (e: Error) => finish(new Error(`Edge 语音连接失败：${e.message}`)));
		ws.on("close", () => finish(new Error("Edge 语音连接提前关闭")));
	});
}
