import { describe, expect, it } from "vitest";
import { withPolicyKeys } from "../src/agent/codex/codex-policy.ts";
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

describe("policy keys in the user config", () => {
	const keys = { top: { model_auto_compact_token_limit: "800", openai_base_url: '"http://relay/__veil/openai"' }, features: { shell_tool: "false" } };

	it("leaves the config alone without keys", () => {
		expect(withPolicyKeys('model = "gpt-5"\n', { top: {}, features: {} })).toBe('model = "gpt-5"\n');
	});

	it("puts the keys first and the toggles as dotted keys", () => {
		expect(withPolicyKeys('model = "gpt-5"\n\n[mcp_servers.x]\ncommand = "y"', keys)).toBe(
			['model_auto_compact_token_limit = 800', 'openai_base_url = "http://relay/__veil/openai"', "features.shell_tool = false", 'model = "gpt-5"', "", "[mcp_servers.x]", 'command = "y"'].join("\n"),
		);
	});

	it("removes the user's own values for those keys, quoted, dotted or multi-line", () => {
		const user = ['model_auto_compact_token_limit = 5', '"openai_base_url" = """', "https://x", '"""', "features.shell_tool = true", "features.view_image = true", "keep = 1"].join("\n");
		expect(withPolicyKeys(user, keys)).toBe(
			['model_auto_compact_token_limit = 800', 'openai_base_url = "http://relay/__veil/openai"', "features.shell_tool = false", "features.view_image = true", "keep = 1"].join("\n"),
		);
	});

	it("only removes top-level keys, not the same name inside a table", () => {
		const user = ["[profiles.fast]", "model_auto_compact_token_limit = 5"].join("\n");
		expect(withPolicyKeys(user, { top: { model_auto_compact_token_limit: "800" }, features: {} })).toBe(["model_auto_compact_token_limit = 800", ...user.split("\n")].join("\n"));
	});

	it("writes the toggles into the user's [features] table instead of defining it twice", () => {
		const user = ["a = 1", "[features]", "shell_tool = true", "goals = true", "[other]", "b = [", "  1,", "]"].join("\n");
		expect(withPolicyKeys(user, keys)).toBe(
			['model_auto_compact_token_limit = 800', 'openai_base_url = "http://relay/__veil/openai"', "a = 1", "[features]", "shell_tool = false", "goals = true", "[other]", "b = [", "  1,", "]"].join("\n"),
		);
	});
});
