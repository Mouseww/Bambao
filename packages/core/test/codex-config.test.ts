import { describe, expect, it } from "vitest";
import { decodeUserConfig, isConfigLoadError } from "../src/agent/codex/codex-session.ts";

describe("codex user config", () => {
	it("drops a UTF-8 byte order mark and normalises line breaks", () => {
		const raw = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('model = "gpt-5"\rsandbox = "x"\r\n[a]\nb = 1\n')]);
		expect(decodeUserConfig(raw)).toBe('model = "gpt-5"\nsandbox = "x"\n[a]\nb = 1\n');
	});

	it("decodes UTF-16 files written by PowerShell redirection", () => {
		const raw = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('model = "gpt-5"\r\n', "utf16le")]);
		expect(decodeUserConfig(raw)).toBe('model = "gpt-5"\n');
		const be = Buffer.from('a = 1\n', "utf16le").swap16();
		expect(decodeUserConfig(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))).toBe("a = 1\n");
	});

	it("passes plain UTF-8 and empty input through", () => {
		expect(decodeUserConfig(Buffer.from("名称 = 1\n"))).toBe("名称 = 1\n");
		expect(decodeUserConfig(Buffer.alloc(0))).toBe("");
	});

	it("recognises Codex' configuration load failure", () => {
		expect(isConfigLoadError(new Error("thread/start: failed to load configuration: C:\\x\\config.toml:1:148: key with no value, expected `=`"))).toBe(true);
		expect(isConfigLoadError(new Error("something else"))).toBe(false);
	});
});
