import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { crc32, makePdf, makeZip } from "../src/lib/archive.ts";

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder("latin1").decode(b);

describe("crc32", () => {
	it("matches the known value", () => {
		expect(crc32(bytes("hello"))).toBe(0x3610a686);
		expect(crc32(new Uint8Array())).toBe(0);
	});
});

describe("makeZip", () => {
	it("writes entries a reader can find again", () => {
		const files = [
			{ name: "page-01.png", data: bytes("first") },
			{ name: "第二页.png", data: bytes("second page") },
		];
		const zip = makeZip(files);
		const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
		// end of central directory
		const end = zip.length - 22;
		expect(dv.getUint32(end, true)).toBe(0x06054b50);
		expect(dv.getUint16(end + 10, true)).toBe(2);
		let at = dv.getUint32(end + 16, true);
		const found: string[] = [];
		for (let i = 0; i < 2; i++) {
			expect(dv.getUint32(at, true)).toBe(0x02014b50);
			const size = dv.getUint32(at + 24, true);
			const nameLen = dv.getUint16(at + 28, true);
			const off = dv.getUint32(at + 42, true);
			const name = new TextDecoder().decode(zip.slice(at + 46, at + 46 + nameLen));
			expect(dv.getUint32(off, true)).toBe(0x04034b50);
			const lnLen = dv.getUint16(off + 26, true);
			const data = zip.slice(off + 30 + lnLen, off + 30 + lnLen + size);
			expect(crc32(data)).toBe(dv.getUint32(at + 16, true));
			found.push(`${name}=${new TextDecoder().decode(data)}`);
			at += 46 + nameLen;
		}
		expect(found).toEqual(["page-01.png=first", "第二页.png=second page"]);
	});
	it("is deterministic and handles an empty list", () => {
		expect(makeZip([{ name: "a", data: bytes("x") }])).toEqual(makeZip([{ name: "a", data: bytes("x") }]));
		expect(makeZip([]).length).toBe(22);
		void inflateRawSync;
	});
});

describe("makePdf", () => {
	const jpeg = (n: number) => new Uint8Array([0xff, 0xd8, ...Array(n).fill(7), 0xff, 0xd9]);
	it("has a consistent cross-reference table", () => {
		const pdf = makePdf([{ jpeg: jpeg(20), width: 1200, height: 1700 }, { jpeg: jpeg(5), width: 1200, height: 1200 }]);
		const s = text(pdf);
		expect(s.startsWith("%PDF-1.4")).toBe(true);
		expect(s.trimEnd().endsWith("%%EOF")).toBe(true);
		const start = Number(/startxref\n(\d+)/.exec(s)![1]);
		expect(s.slice(start, start + 4)).toBe("xref");
		const entries = [...s.slice(start).matchAll(/(\d{10}) 00000 n /g)].map((m) => Number(m[1]));
		expect(entries).toHaveLength(8);
		entries.forEach((off, i) => expect(s.slice(off, off + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
		expect(s).toContain("/Count 2");
		expect(s).toContain("/MediaBox [0 0 595 843]");
		expect(s).toContain("/MediaBox [0 0 595 595]");
		expect(s).toContain("/Filter /DCTDecode");
	});
	it("keeps the picture bytes intact and sizes the stream right", () => {
		const j = jpeg(30);
		const pdf = makePdf([{ jpeg: j, width: 10, height: 10 }]);
		const s = text(pdf);
		const m = /\/Length (\d+) >>\nstream\n/.exec(s.slice(s.indexOf("/Subtype /Image")))!;
		expect(Number(m[1])).toBe(j.length);
		const at = s.indexOf("/Subtype /Image");
		const streamAt = s.indexOf("stream\n", at) + 7;
		expect(Array.from(pdf.slice(streamAt, streamAt + j.length))).toEqual(Array.from(j));
	});
	it("refuses no pages", () => {
		expect(() => makePdf([])).toThrow();
	});
});
