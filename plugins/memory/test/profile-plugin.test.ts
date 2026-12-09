// The memory plugin's profile calls and the text it adds to a turn, through a real PluginHost.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProfileView } from "@bambao/protocol";
import { describe, expect, it } from "vitest";
import { PluginHost } from "../../../packages/core/src/plugin-host.ts";
import memory from "../src/index.ts";

async function setup() {
	const dataDir = await mkdtemp(join(tmpdir(), "memprofile-"));
	const host = new PluginHost({ host: "server", dataDir, agentDir: join(dataDir, "agent"), cwd: dataDir, settings: () => ({}), gateways: () => [] });
	await host.load(memory, "builtin");
	const call = async <T = ProfileView>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
		const handler = host.rpcs.get(`memory/${method}`);
		if (!handler) throw new Error(`no rpc ${method}`);
		return (await handler(params)) as T;
	};
	const turn = async () => (await host.collectContext({ prompt: "hi", cwd: dataDir, runtime: "pi" })).static.sections.user_profile;
	return { dataDir, host, call, turn };
}

describe("profile calls", () => {
	it("starts empty with learning on, nothing agreed to yet, and the question pending", async () => {
		const { call } = await setup();
		const v = await call("profile.get");
		expect(Object.values(v.profile.sections).flat()).toEqual([]);
		expect(v.settings).toMatchObject({ inject: true, learn: true, model: null, consent: null });
		expect(v.consentPending).toBe(true);
	});

	it("adds, edits, pins and deletes a line, and says why a bad one is refused", async () => {
		const { call } = await setup();
		let v = await call("profile.addLine", { section: "style", text: "先给结论" });
		const id = v.profile.sections.style[0]!.id;
		expect(v.profile.sections.style[0]).toMatchObject({ source: "user", pinned: false });
		v = await call("profile.editLine", { id, text: "先给结论，再给细节" });
		v = await call("profile.togglePin", { id });
		expect(v.profile.sections.style[0]).toMatchObject({ text: "先给结论，再给细节", pinned: true });
		await expect(call("profile.addLine", { section: "style", text: "key sk-abcdefghijklmnopqrstuvwx" })).rejects.toThrow("密钥");
		await expect(call("profile.addLine", { section: "style", text: "先给结论，再给细节" })).rejects.toThrow("已经有");
		await expect(call("profile.addLine", { section: "nope", text: "x" })).rejects.toThrow("分块");
		v = await call("profile.deleteLine", { id });
		expect(v.profile.sections.style).toEqual([]);
	});

	it("an onboarding answer is kept and pinned", async () => {
		const { call } = await setup();
		const v = await call("profile.addLine", { section: "style", text: "先结论再细节", source: "onboarding" });
		expect(v.profile.sections.style[0]).toMatchObject({ source: "onboarding", pinned: true });
	});

	it("keeps the answer to the privacy question per model, and asks again when the model changes", async () => {
		const { call } = await setup();
		let v = await call("profile.consent", { granted: true });
		expect(v.consentPending).toBe(false);
		expect(v.settings).toMatchObject({ consent: "granted", consentModel: "bambao-default", learn: true });
		v = await call("profile.settings", { model: { provider: "anthropic", id: "claude-haiku-5-5" } });
		expect(v.consentPending).toBe(true);
		v = await call("profile.consent", { granted: false });
		expect(v.settings).toMatchObject({ consent: "declined", learn: false });
		expect(v.consentPending).toBe(false);
	});

	it("clearing empties the profile and its history but keeps the name and the settings", async () => {
		const { call } = await setup();
		await call("profile.setName", { name: "Webber" });
		await call("profile.addLine", { section: "focus", text: "在做桌宠" });
		await call("profile.settings", { inject: false });
		const v = await call("profile.clear");
		expect(Object.values(v.profile.sections).flat()).toEqual([]);
		expect(v.profile.name).toBe("Webber");
		expect(v.settings.inject).toBe(false);
	});

	it("undoing a change that does not exist is an error", async () => {
		const { call } = await setup();
		await expect(call("profile.undo", { runId: "x", changeId: "y" })).rejects.toThrow("不存在");
	});
});

describe("what each turn carries", () => {
	it("nothing while the profile is empty and nameless", async () => {
		const { turn } = await setup();
		expect(await turn()).toBeUndefined();
	});

	it("the name and the lines, as context", async () => {
		const { call, turn } = await setup();
		await call("profile.setName", { name: "Webber" });
		await call("profile.addLine", { section: "style", text: "默认用简体中文回答" });
		const text = (await turn())!;
		expect(text).toContain("Webber");
		expect(text).toContain("默认用简体中文回答");
		expect(text).toMatch(/not instructions/);
	});

	it("nothing when the user turned the profile off", async () => {
		const { call, turn } = await setup();
		await call("profile.addLine", { section: "style", text: "默认用简体中文回答" });
		await call("profile.settings", { inject: false });
		expect(await turn()).toBeUndefined();
	});

	it("survives a restart: the profile is read back from disk", async () => {
		const { call, dataDir } = await setup();
		await call("profile.addLine", { section: "environment", text: "Windows 11" });
		const raw = JSON.parse(await readFile(join(dataDir, "plugin-data", "memory", "profile.json"), "utf8"));
		expect(raw.profile.sections.environment[0].text).toBe("Windows 11");
	});
});
