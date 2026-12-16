import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyzePlugin, type PluginBundle, type PluginBundleFile, type PluginInfo } from "@bambao/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bundleSha, PluginMarket } from "../src/plugin-market.ts";

const CODE = `export default { name: "weather", setup(ctx) {
	ctx.tools.register({ name: "get_weather", async execute() { return fetch("https://api.open-meteo.com/v1"); } });
} };`;

function bundle(version = "1.0.0", code = CODE): PluginBundle {
	return {
		format: "bambao-plugin",
		formatVersion: 1,
		manifest: { name: "weather", version, displayName: "天气", description: "查天气", category: "tools", permissions: { capabilities: ["tools", "network"], hosts: ["api.open-meteo.com"] } },
		files: [{ path: "index.js", content: code }],
	};
}

let dataDir: string;
let list: PluginInfo[];
let enabled: Record<string, boolean>;
let calls: { method: string; path: string; body?: unknown }[];
/** What the fake Center answers, by "METHOD path". */
let answers: Record<string, unknown>;

function market(): PluginMarket {
	return new PluginMarket({
		dataDir,
		now: () => 1000,
		plugins: {
			list: () => list,
			async install({ name, files, version }: { name: string; files: PluginBundleFile[]; version?: string }) {
				for (const f of files) {
					const target = join(dataDir, "plugins", name, f.path);
					await mkdir(dirname(target), { recursive: true });
					await writeFile(target, f.content);
				}
				await writeFile(join(dataDir, "plugins", name, "package.json"), JSON.stringify({ name, version }));
				const info: PluginInfo = { id: `directory:${name}`, name, version: version!, source: "directory", status: "loaded", panels: [], toggleable: true, removable: true, notes: [] };
				list = [...list.filter((p) => p.id !== info.id), info];
				return { plugin: info, updated: false, hot: true, restartReasons: [] };
			},
			async setEnabled(id: string, on: boolean) {
				enabled[id] = on;
				return list.find((p) => p.id === id)!;
			},
		},
		center: async (method, path, opts) => {
			calls.push({ method, path, ...(opts?.body !== undefined ? { body: opts.body } : {}) });
			const a = answers[`${method} ${path}`];
			if (a instanceof Error) throw a;
			return a ?? { error: { code: "not_found" } };
		},
	});
}

const served = (b: PluginBundle, over: Record<string, unknown> = {}) => ({ bundle: b, sha256: bundleSha(b), analysis: analyzePlugin(b.files, b.manifest.permissions), ...over });
const BUNDLE_PATH = (v: string) => `GET /api/v1/market/plugins/weather/versions/${v}/bundle`;

beforeEach(async () => {
	dataDir = await mkdtemp(join(tmpdir(), "plugmarket-"));
	list = [];
	enabled = {};
	calls = [];
	answers = {};
});
afterEach(() => rm(dataDir, { recursive: true, force: true }));

describe("installing from the market", () => {
	it("installs a verified version, records it and counts the install", async () => {
		answers[BUNDLE_PATH("1.0.0")] = served(bundle());
		const m = market();
		await m.install("weather", "1.0.0");
		expect(await readFile(join(dataDir, "plugins", "weather", "index.js"), "utf8")).toBe(CODE);
		const state = await m.installed();
		expect(state.plugins).toEqual([expect.objectContaining({ name: "weather", version: "1.0.0", displayName: "天气", modified: false, permissions: { capabilities: ["tools", "network"], hosts: ["api.open-meteo.com"] } })]);
		await new Promise((r) => setTimeout(r, 0));
		expect(calls.map((c) => `${c.method} ${c.path}`)).toContain("POST /api/v1/market/plugins/weather/installs");
	});

	it("stops before writing anything when the bundle does not match its hash", async () => {
		answers[BUNDLE_PATH("1.0.0")] = served(bundle(), { sha256: "0".repeat(64) });
		await expect(market().install("weather", "1.0.0")).rejects.toThrow(/pluginMarketHashMismatch/);
		expect(list).toEqual([]);
	});

	it("stops when the local analysis disagrees with Center's", async () => {
		const b = bundle();
		answers[BUNDLE_PATH("1.0.0")] = served(b, { analysis: { ...analyzePlugin(b.files), capabilities: ["tools"] } });
		await expect(market().install("weather", "1.0.0")).rejects.toThrow(/pluginMarketAnalysisMismatch/);
	});

	it("stops when the code does what the manifest does not declare", async () => {
		const b = bundle("1.0.0", `${CODE}\nimport cp from "node:child_process";`);
		answers[BUNDLE_PATH("1.0.0")] = served(b, { analysis: analyzePlugin(b.files) });
		await expect(market().install("weather", "1.0.0")).rejects.toThrow(/pluginMarketBlocked/);
	});

	it("will not overwrite a local plugin of the same name", async () => {
		list = [{ id: "directory:weather", name: "weather", source: "directory", status: "loaded", panels: [], toggleable: true, removable: true, notes: [] }];
		await expect(market().install("weather", "1.0.0")).rejects.toThrow(/pluginMarketLocalName/);
		expect(calls).toEqual([]);
	});

	it("notices files edited after install", async () => {
		answers[BUNDLE_PATH("1.0.0")] = served(bundle());
		const m = market();
		await m.install("weather", "1.0.0");
		await writeFile(join(dataDir, "plugins", "weather", "index.js"), `${CODE}\n// mine`);
		expect((await m.installed()).plugins[0]?.modified).toBe(true);
	});
});

describe("checking with Center", () => {
	it("remembers updates and switches off revoked versions once", async () => {
		answers[BUNDLE_PATH("1.0.0")] = served(bundle());
		const m = market();
		await m.install("weather", "1.0.0");
		const update = { name: "weather", version: "1.1.0", note: "新功能", permissions: { capabilities: ["tools", "network"], hosts: ["api.open-meteo.com", "api.github.com"] } };
		answers["POST /api/v1/market/plugins/check"] = { updates: [update], revoked: [] };
		let state = await m.check();
		expect(calls.at(-1)?.body).toEqual({ installed: [{ name: "weather", version: "1.0.0" }] });
		expect(state.plugins[0]?.update).toEqual({ version: "1.1.0", note: "新功能", permissions: update.permissions });
		expect(state.checkedAt).toBe(1000);

		answers["POST /api/v1/market/plugins/check"] = { updates: [], revoked: [{ name: "weather", version: "1.0.0", note: "上传数据" }] };
		state = await m.check();
		expect(enabled["directory:weather"]).toBe(false);
		expect(state.plugins[0]?.revoked).toEqual({ version: "1.0.0", note: "上传数据" });
		// The user turned it back on: a later check does not switch it off again.
		enabled = {};
		await m.check();
		expect(enabled).toEqual({});
	});

	it("drops records of plugins deleted from the plugins page", async () => {
		answers[BUNDLE_PATH("1.0.0")] = served(bundle());
		const m = market();
		await m.install("weather", "1.0.0");
		list = [];
		expect((await m.installed()).plugins).toEqual([]);
	});
});

describe("publishing", () => {
	async function localPlugin(code = CODE) {
		await mkdir(join(dataDir, "plugins", "weather", "lib"), { recursive: true });
		await writeFile(join(dataDir, "plugins", "weather", "index.js"), code);
		await writeFile(join(dataDir, "plugins", "weather", "lib", "util.js"), "export const x = 1;");
		await writeFile(join(dataDir, "plugins", "weather", "package.json"), JSON.stringify({ name: "weather", version: "0.3.0" }));
		list = [{ id: "directory:weather", name: "weather", source: "directory", status: "loaded", panels: [], toggleable: true, removable: true, notes: [] }];
	}

	it("shows a local plugin as it would be published", async () => {
		await localPlugin();
		const d = await market().local("weather");
		expect(d).toMatchObject({ name: "weather", version: "0.3.0", files: [{ path: "index.js" }, { path: "lib/util.js" }], permissions: { capabilities: ["tools", "network"], hosts: ["api.open-meteo.com"] } });
	});

	it("sends the folder as a bundle with permissions from the analysis", async () => {
		await localPlugin();
		answers["POST /api/v1/market/plugins"] = { name: "weather", version: "1.0.0", status: "pending" };
		const r = await market().publish({ name: "weather", version: "1.0.0", displayName: " 天气 ", description: "查天气", category: "tools", icon: "🌤", note: "首发" });
		expect(r).toMatchObject({ status: "pending" });
		const body = calls.at(-1)?.body as { bundle: PluginBundle; note: string };
		expect(body.note).toBe("首发");
		expect(body.bundle.manifest).toMatchObject({ displayName: "天气", icon: "🌤", permissions: { capabilities: ["tools", "network"], hosts: ["api.open-meteo.com"] } });
		expect(body.bundle.files.map((f) => f.path)).toEqual(["index.js", "lib/util.js"]);
	});

	it("does not send a plugin the analysis blocks", async () => {
		await localPlugin(`${CODE}\neval("1");`);
		const r = (await market().publish({ name: "weather", version: "1.0.0", displayName: "天气", description: "", category: "tools", note: "" })) as { error: { data: { reason: string } } };
		expect(r.error.data.reason).toBe("analysis");
		expect(calls).toEqual([]);
	});

	it("refuses anything that is not a local folder plugin", async () => {
		await expect(market().local("memory")).rejects.toThrow(/pluginMarketNotLocal/);
	});
});
