import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decodeWav16 } from "../src/index.ts";
import { encodeWav16, localTtsPaths, normalizePeak, synthesizeLocal } from "../src/localTts.ts";

describe("encodeWav16", () => {
	it("halves the rate and averages neighbouring samples", () => {
		const { wav, sampleRate } = encodeWav16(new Float32Array([0.5, 0.5, -0.5, -0.5, 1, 0]), 44100);
		expect(sampleRate).toBe(22050);
		const back = decodeWav16(wav);
		expect(back.sampleRate).toBe(22050);
		expect(back.samples.length).toBe(3);
		expect(back.samples[0]).toBeCloseTo(0.5, 3);
		expect(back.samples[1]).toBeCloseTo(-0.5, 3);
		expect(back.samples[2]).toBeCloseTo(0.5, 3);
	});
	it("clips values outside -1..1 instead of wrapping", () => {
		const back = decodeWav16(encodeWav16(new Float32Array([3, 3, -3, -3]), 44100).wav);
		expect(back.samples[0]).toBeCloseTo(1, 3);
		expect(back.samples[1]).toBeCloseTo(-1, 3);
	});
});

describe("normalizePeak", () => {
	it("lifts a quiet line so its peak sits at the target", () => {
		const out = normalizePeak(new Float32Array([0.1, -0.17, 0.05]), 0.85);
		expect(Math.max(...out.map(Math.abs))).toBeCloseTo(0.85, 5);
		expect(out[0]).toBeCloseTo(0.5, 5);
	});
	it("leaves silence and near-silence alone, and caps the gain", () => {
		const silent = new Float32Array([0, 0.001, -0.002]);
		expect(normalizePeak(silent)).toBe(silent);
		expect(normalizePeak(new Float32Array([0.02]), 0.85, 8)[0]).toBeCloseTo(0.16, 5);
	});
});

describe("localTtsPaths", () => {
	it("is undefined until both runtimes are set and installed", () => {
		expect(localTtsPaths({})).toBeUndefined();
		const root = mkdtempSync(join(tmpdir(), "tts-"));
		const addon = join(root, "addon");
		const model = join(root, "model");
		mkdirSync(join(addon, "node_modules", "sherpa-onnx-node"), { recursive: true });
		mkdirSync(model, { recursive: true });
		const env = { SHERPA_ONNX_DIR: addon, MELO_TTS_MODEL_DIR: model };
		expect(localTtsPaths(env)).toBeUndefined();
		writeFileSync(join(addon, "node_modules", "sherpa-onnx-node", "package.json"), "{}");
		for (const f of ["model.onnx", "tokens.txt", "lexicon.txt"]) writeFileSync(join(model, f), "x");
		writeFileSync(join(model, "number.fst"), "x");
		const paths = localTtsPaths(env);
		expect(paths?.model).toBe(join(model, "model.onnx"));
		// only the normalisers the model really ships are passed on
		expect(paths?.rules).toEqual([join(model, "number.fst")]);
	});
});

describe("synthesizeLocal", () => {
	it("loads the model without holding the event loop", async () => {
		// The sync constructor of the real addon reads the whole model on the main thread and froze the server for seconds.
		const addon = mkdtempSync(join(tmpdir(), "tts-addon-"));
		const pkg = join(addon, "node_modules", "sherpa-onnx-node");
		mkdirSync(pkg, { recursive: true });
		writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "sherpa-onnx-node", main: "index.js" }));
		writeFileSync(
			join(pkg, "index.js"),
			`class OfflineTts {
				constructor() { if (!OfflineTts.building) throw new Error("loaded synchronously"); }
				static async createAsync() { OfflineTts.building = true; const t = new OfflineTts(); OfflineTts.building = false; return t; }
				async generateAsync() { return { samples: new Float32Array([0.5, 0.5]), sampleRate: 44100 }; }
			}
			module.exports = { OfflineTts, GenerationConfig: class {} };`,
		);
		const paths = { pkg: join(pkg, "package.json"), dir: addon, model: join(addon, "model.onnx"), tokens: "t", lexicon: "l", rules: [] };
		await expect(synthesizeLocal("你好", 1, paths)).resolves.toMatchObject({ mimeType: "audio/wav" });
	});
	it("explains how to install when the runtimes are missing", async () => {
		await expect(synthesizeLocal("你好", 1, undefined)).rejects.toThrow("还没有安装");
	});
	it("refuses empty text", async () => {
		const paths = { pkg: "p", dir: "d", model: "m", tokens: "t", lexicon: "l", rules: [] };
		await expect(synthesizeLocal("  ", 1, paths)).rejects.toThrow("没有要朗读的文字");
	});
});
