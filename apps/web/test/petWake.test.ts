import { describe, expect, it, vi } from "vitest";
import { matchWake, wakeAliases } from "../src/lib/petWake.ts";

// voice.ts pulls in the app store (it reads `window` on load); the matching under test needs none of it
vi.mock("../src/lib/voice.ts", () => ({ encodeWav: () => new Blob(), resample: (x: unknown) => x }));
import { speakable } from "../src/lib/petVoice.ts";

describe("matchWake", () => {
	it("hears her name at the start and returns the request", () => {
		expect(matchWake("八宝，看看电脑为什么卡", "八宝")).toEqual({ hit: true, rest: "看看电脑为什么卡" });
		expect(matchWake("嘿 八宝 帮我清理一下", "八宝")).toEqual({ hit: true, rest: "帮我清理一下" });
		expect(matchWake("Hey Bambao, what is eating my memory?", "八宝")).toEqual({ hit: true, rest: "what is eating my memory?" });
	});
	it("takes her name alone as a wake-up with no request", () => {
		expect(matchWake("八宝。", "八宝")).toEqual({ hit: true, rest: "" });
	});
	it("accepts sound-alike spellings of the name", () => {
		expect(matchWake("巴宝 打开记事本", "八宝").hit).toBe(true);
	});
	it("ignores her name in the middle of other talk", () => {
		expect(matchWake("我昨天跟同事说八宝挺好用的", "八宝").hit).toBe(false);
		expect(matchWake("今天天气不错", "八宝").hit).toBe(false);
	});
	it("follows a custom wake word", () => {
		expect(matchWake("贾维斯，锁屏", "贾维斯")).toEqual({ hit: true, rest: "锁屏" });
		expect(matchWake("八宝，锁屏", "贾维斯").hit).toBe(false);
		expect(wakeAliases("贾维斯")).toEqual(["贾维斯"]);
	});
});

describe("speakable", () => {
	it("strips what should not be read out", () => {
		expect(speakable("**结论**：看 [这里](https://a.b/c)，运行 `npm i`")).toBe("结论：看 这里，运行 npm i");
		expect(speakable("```js\nx()\n```完成")).toBe("完成");
	});
});
