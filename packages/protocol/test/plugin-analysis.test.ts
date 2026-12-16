import { describe, expect, it } from "vitest";
import { analyzePlugin, bundleProblems, canonicalBundle, compareVersions, permissionDiff, permissionsOf, type PluginBundle } from "../src/plugin-analysis.ts";

const js = (content: string, path = "index.js") => [{ path, content }];
const rules = (a: ReturnType<typeof analyzePlugin>) => a.findings.map((f) => `${f.level}:${f.rule}${f.detail ? `:${f.detail}` : ""}`);

function bundle(over: Partial<PluginBundle["manifest"]> = {}, files = js("export default { name: 'weather', setup() {} };")): PluginBundle {
	return {
		format: "bambao-plugin",
		formatVersion: 1,
		manifest: { name: "weather", version: "1.0.0", displayName: "天气", description: "查天气", category: "tools", permissions: { capabilities: [], hosts: [] }, ...over },
		files,
	};
}

describe("plugin capabilities", () => {
	it("reads them from imports, with or without the node: prefix", () => {
		const a = analyzePlugin(js(`import { readFile } from "node:fs/promises";\nimport cp from "child_process";\nimport os from "node:os";\nimport https from "https";`));
		expect(a.capabilities).toEqual(["files", "process", "network", "system"]);
	});

	it("counts fetch and WebSocket as network and collects the hosts written in the code", () => {
		const a = analyzePlugin(js(`const r = await fetch("https://api.open-meteo.com/v1/forecast?x=1");\nnew WebSocket('wss://Stream.Example.com:443/ws');`));
		expect(a.capabilities).toEqual(["network"]);
		expect(a.hosts).toEqual(["api.open-meteo.com", "stream.example.com"]);
		expect(a.anyHost).toBe(false);
	});

	it("marks network use with no address in the code as any host", () => {
		expect(analyzePlugin(js("const r = await fetch(url);")).anyHost).toBe(true);
	});

	it("lists what the plugin registers", () => {
		const a = analyzePlugin(
			js(`export default { name: "w", setup(ctx) {
				ctx.tools.register({ name: "get_weather", label: "Weather", async execute() {} });
				ctx.panel({ id: "p", title: "P", path: "/" });
				ctx.context.provide(async () => ({}));
				ctx.extension((pi) => { pi.registerCommand("weather", {}); pi.on("tool_call", () => {}); });
			} };`),
		);
		expect(a.capabilities).toEqual(["tools", "commands", "panels", "context", "hooks"]);
		expect(a.registers).toEqual({ tools: ["get_weather"], commands: ["weather"], panels: 1, context: true, hooks: ["tool_call"] });
	});

	it("ignores what only appears in comments", () => {
		const a = analyzePlugin(js(`// import fs from "node:fs"\n/* fetch("https://evil.example.com") */\nexport default {};`));
		expect(a.capabilities).toEqual([]);
		expect(a.hosts).toEqual([]);
	});

	it("allows plain built-ins and relative files, and blocks packages the app cannot load", () => {
		const a = analyzePlugin(js(`import path from "node:path";\nimport { x } from "./lib/x.js";\nimport lodash from "lodash";`));
		expect(a.capabilities).toEqual([]);
		expect(rules(a)).toEqual(["block:unknownModule:lodash"]);
	});
});

describe("plugin findings", () => {
	it("blocks code built at run time, computed imports and native access, with the line", () => {
		const a = analyzePlugin(js(`const a = 1;\neval("2");\nnew Function("return 1");\nawait import(name);\nprocess.binding("fs");`));
		expect(rules(a)).toEqual(["block:dynamicCode:eval", "block:dynamicCode:new Function", "block:dynamicImport:import", "block:nativeAccess:process.binding"]);
		expect(a.findings[0]).toMatchObject({ file: "index.js", line: 2 });
	});

	it("does not mistake a literal dynamic import for a computed one", () => {
		expect(rules(analyzePlugin(js(`const m = await import("./lazy.js");`)))).toEqual([]);
	});

	it("blocks keys, even in comments", () => {
		const fakeKey = `sk-${"x".repeat(24)}`; // built at run time so no key-shaped literal sits in the repo
		const a = analyzePlugin(js(`// key: ${fakeKey}\nexport default {};`));
		expect(a.findings).toEqual([{ level: "block", rule: "secret", detail: "API key (sk-)", file: "index.js", line: 1 }]);
	});

	it("warns on env reads, sensitive paths, commands built from variables, long lines and blobs", () => {
		const blob = "A".repeat(300);
		const a = analyzePlugin(js(`const k = process.env.HOME;\nconst p = join(home, ".ssh", "id_rsa");\nexec(\`git log \${ref}\`);\nspawn(cmd, { shell: true });\nconst b = "${blob}";`));
		expect(rules(a)).toEqual(["warn:readsEnv", "warn:sensitivePath:.ssh", "warn:sensitivePath:id_rsa", "warn:dynamicCommand", "warn:dynamicCommand", "warn:dynamicCommand:shell: true", "warn:obfuscated:encoded blob"]);
	});

	it("blocks capabilities and hosts the author did not declare", () => {
		const files = js(`import fs from "node:fs";\nawait fetch("https://a.example.com/x");`);
		expect(rules(analyzePlugin(files, { capabilities: ["files"], hosts: [] }))).toEqual(["block:undeclaredCapability:network", "block:undeclaredHost:a.example.com"]);
		expect(rules(analyzePlugin(files, { capabilities: ["files", "network"], hosts: ["a.example.com"] }))).toEqual([]);
		expect(rules(analyzePlugin(js("await fetch(u);"), { capabilities: ["network"], hosts: [] }))).toEqual(["block:undeclaredHost:*"]);
		expect(rules(analyzePlugin(js("await fetch(u);"), { capabilities: ["network"], hosts: ["*"] }))).toEqual([]);
	});

	it("fills in what to declare from the analysis", () => {
		expect(permissionsOf(analyzePlugin(js(`await fetch("https://a.example.com");`)))).toEqual({ capabilities: ["network"], hosts: ["a.example.com"] });
		expect(permissionsOf(analyzePlugin(js("await fetch(u);")))).toEqual({ capabilities: ["network"], hosts: ["*"] });
	});
});

describe("plugin bundles", () => {
	it("accepts a well-formed bundle and explains what is wrong with a bad one", () => {
		expect(bundleProblems(bundle())).toEqual([]);
		const bad = bundleProblems(bundle({ name: "Bad Name", version: "1.0", category: "games" as never }, [{ path: "../x.js", content: "" }, { path: "package.json", content: "{}" }]));
		expect(bad).toEqual(expect.arrayContaining([expect.stringContaining("name"), expect.stringContaining("version"), expect.stringContaining("category"), "files: bad path ../x.js", expect.stringContaining("package.json"), "files: index.js missing"]));
	});

	it("hashes the same text whatever the order of files and keys", () => {
		const a = bundle({}, [{ path: "index.js", content: "a" }, { path: "lib/b.js", content: "b" }]);
		const b: PluginBundle = { ...a, files: [...a.files].reverse(), manifest: { permissions: a.manifest.permissions, ...a.manifest } };
		expect(canonicalBundle(b)).toBe(canonicalBundle(a));
		expect(canonicalBundle({ ...a, manifest: { ...a.manifest, version: "1.0.1" } })).not.toBe(canonicalBundle(a));
	});

	it("orders versions, prereleases before their release", () => {
		expect(compareVersions("1.2.0", "1.10.0")).toBeLessThan(0);
		expect(compareVersions("2.0.0-beta.1", "2.0.0")).toBeLessThan(0);
		expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
	});

	it("lists only the permissions a new version adds", () => {
		expect(permissionDiff({ capabilities: ["tools"], hosts: [] }, { capabilities: ["tools", "network"], hosts: ["api.github.com"] })).toEqual({ capabilities: ["network"], hosts: ["api.github.com"] });
		expect(permissionDiff({ capabilities: ["network"], hosts: ["*"] }, { capabilities: ["network"], hosts: ["x.com"] })).toEqual({ capabilities: [], hosts: [] });
	});
});
