import { describe, expect, it } from "vitest";
import { buildSsml, defaultEdgeVoice, escapeXml, parseFrame, secMsGec } from "../src/edgeTts.ts";

describe("secMsGec", () => {
	it("is an upper-case SHA-256 that only changes every 5 minutes", () => {
		const t = Date.UTC(2026, 11, 9, 1, 30, 0);
		const a = secMsGec(t);
		expect(a).toMatch(/^[0-9A-F]{64}$/);
		expect(secMsGec(t + 120_000)).toBe(a);
		expect(secMsGec(t + 300_000)).not.toBe(a);
	});
});

describe("buildSsml", () => {
	it("escapes the text so it cannot add markup", () => {
		expect(escapeXml(`a<b>&"c'`)).toBe("a&lt;b&gt;&amp;&quot;c&apos;");
		const ssml = buildSsml("</voice><x/>", "zh-CN-XiaoxiaoNeural");
		expect(ssml).not.toContain("<x/>");
		expect(ssml).toContain("xml:lang='zh-CN'");
	});
	it("turns the rate into a percentage", () => {
		expect(buildSsml("hi", "en-US-AriaNeural", 1.25)).toContain("rate='+25%'");
		expect(buildSsml("hi", "en-US-AriaNeural", 0.8)).toContain("rate='-20%'");
		expect(buildSsml("hi", "en-US-AriaNeural")).toContain("rate='+0%'");
	});
	it("refuses a voice name that is not a plain voice id", () => {
		expect(() => buildSsml("hi", "x'><evil/>")).toThrow();
	});
});

describe("defaultEdgeVoice", () => {
	it("follows the language of the text", () => {
		expect(defaultEdgeVoice("你好")).toMatch(/^zh-CN/);
		expect(defaultEdgeVoice("hello")).toMatch(/^en-US/);
	});
});

describe("parseFrame", () => {
	const bin = (header: string, body: number[]) => {
		const h = Buffer.from(header);
		const len = Buffer.alloc(2);
		len.writeUInt16BE(h.length);
		return new Uint8Array(Buffer.concat([len, h, Buffer.from(body)]));
	};
	it("takes the audio after the header", () => {
		const f = parseFrame(bin("X-RequestId:1\r\nPath:audio\r\n", [1, 2, 3]), true);
		expect(f).toEqual({ kind: "audio", data: new Uint8Array([1, 2, 3]) });
	});
	it("ignores binary frames that are not audio", () => {
		expect(parseFrame(bin("Path:response\r\n", [9]), true).kind).toBe("other");
	});
	it("sees the end of the turn", () => {
		expect(parseFrame(new Uint8Array(Buffer.from("X-RequestId:1\r\nPath:turn.end\r\n\r\n{}")), false).kind).toBe("end");
		expect(parseFrame(new Uint8Array(Buffer.from("Path:turn.start\r\n\r\n{}")), false).kind).toBe("other");
	});
});
