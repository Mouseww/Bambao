import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decodeWav16, localPaths, transcribeLocal } from "../src/index.ts";

/** A 16-bit PCM WAV, interleaved when there are several channels. */
function wav(samples: number[], rate = 16000, channels = 1, bits = 16): Uint8Array {
	const data = new DataView(new ArrayBuffer(samples.length * 2));
	samples.forEach((s, i) => data.setInt16(i * 2, s, true));
	const out = new Uint8Array(44 + data.byteLength);
	const v = new DataView(out.buffer);
	const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
	str(0, "RIFF");
	v.setUint32(4, 36 + data.byteLength, true);
	str(8, "WAVE");
	str(12, "fmt ");
	v.setUint32(16, 16, true);
	v.setUint16(20, 1, true);
	v.setUint16(22, channels, true);
	v.setUint32(24, rate, true);
	v.setUint32(28, rate * channels * (bits / 8), true);
	v.setUint16(32, channels * (bits / 8), true);
	v.setUint16(34, bits, true);
	str(36, "data");
	v.setUint32(40, data.byteLength, true);
	out.set(new Uint8Array(data.buffer), 44);
	return out;
}

describe("decodeWav16", () => {
	it("reads the rate and scales 16-bit samples to -1..1", () => {
		const r = decodeWav16(wav([0, 16384, -16384, -32768], 16000));
		expect(r.sampleRate).toBe(16000);
		expect([...r.samples]).toEqual([0, 0.5, -0.5, -1]);
	});
	it("averages the channels of stereo audio", () => {
		const r = decodeWav16(wav([16384, -16384, 8192, 8192], 44100, 2));
		expect(r.sampleRate).toBe(44100);
		expect([...r.samples]).toEqual([0, 0.25]);
	});
	it("refuses anything that is not 16-bit PCM WAV", () => {
		expect(() => decodeWav16(new Uint8Array(100))).toThrow(/WAV/);
		expect(() => decodeWav16(wav([1, 2, 3], 16000, 1, 8))).toThrow(/16 位/);
	});
});

describe("localPaths", () => {
	it("needs both runtime directories and their files", () => {
		const addon = mkdtempSync(join(tmpdir(), "asr-addon-"));
		const model = mkdtempSync(join(tmpdir(), "asr-model-"));
		expect(localPaths({})).toBeUndefined();
		expect(localPaths({ SHERPA_ONNX_DIR: addon, SENSEVOICE_MODEL_DIR: model })).toBeUndefined();
		mkdirSync(join(addon, "node_modules", "sherpa-onnx-node"), { recursive: true });
		writeFileSync(join(addon, "node_modules", "sherpa-onnx-node", "package.json"), "{}");
		writeFileSync(join(model, "model.int8.onnx"), "x");
		expect(localPaths({ SHERPA_ONNX_DIR: addon, SENSEVOICE_MODEL_DIR: model })).toBeUndefined(); // tokens.txt still missing
		writeFileSync(join(model, "tokens.txt"), "x");
		expect(localPaths({ SHERPA_ONNX_DIR: addon, SENSEVOICE_MODEL_DIR: model })).toMatchObject({ onnx: join(model, "model.int8.onnx"), tokens: join(model, "tokens.txt") });
	});
});

describe("transcribeLocal", () => {
	it("says so when the engine is not installed", async () => {
		await expect(transcribeLocal(wav([1, 2, 3]), "", undefined)).rejects.toThrow(/还没有安装/);
	});

	// Real recognition; runs only where the runtimes are installed: SHERPA_ONNX_DIR and SENSEVOICE_MODEL_DIR set in the environment.
	const model = process.env.SENSEVOICE_MODEL_DIR;
	it.skipIf(!localPaths())("recognises the model's own Chinese and English samples", async () => {
		const zh = await transcribeLocal(new Uint8Array(readFileSync(join(model ?? "", "test_wavs", "zh.wav"))), "", localPaths());
		expect(zh).toContain("开饭时间");
		const en = await transcribeLocal(new Uint8Array(readFileSync(join(model ?? "", "test_wavs", "en.wav"))), "en", localPaths());
		expect(en.toLowerCase()).toContain("tribal chieftain");
	}, 60_000);
});
