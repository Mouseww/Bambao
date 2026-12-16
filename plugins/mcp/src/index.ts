import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { HttpTransport, McpClient, StdioTransport, type Transport } from "./client.ts";
import { createJsonStore, definePlugin } from "@bambao/plugin-sdk";
import type { McpMarketPage, McpProbeResult, McpServerInfo, McpServerSpec } from "@bambao/protocol";
import { parseImportKeys, publicCandidates, scanImports, selectImports } from "./import.ts";
import { resolveRegistry, searchRegistry } from "./market.ts";
import { fromPiConfig, mergeSpec, NAME_PATTERN, parseSpec, redactSpec, toPiConfig } from "./spec.ts";

interface State {
	servers: Record<string, McpServerSpec>;
}

const PROBE_TIMEOUT_MS = 20_000;

function expandEnv(value: string): string {
	return value.replace(/\$\{([A-Za-z_]\w*)\}/g, (_, name: string) => process.env[name] ?? "");
}

function expandRecord(record: Record<string, string> | undefined): Record<string, string> | undefined {
	return record && Object.fromEntries(Object.entries(record).map(([k, v]) => [k, expandEnv(v)]));
}

function transportFor(spec: McpServerSpec, cwd: string): Transport {
	if (spec.type === "http") return new HttpTransport({ url: spec.url ?? "", headers: expandRecord(spec.headers) });
	return new StdioTransport({ command: spec.command ?? "", args: spec.args, env: expandRecord(spec.env), cwd: spec.cwd ?? cwd });
}

/** Connect once, list tools, disconnect: lets users check a server before an agent depends on it. */
export async function probe(spec: McpServerSpec, cwd: string): Promise<McpProbeResult> {
	const started = performance.now();
	const client = new McpClient(transportFor(spec, cwd));
	const signal = AbortSignal.timeout(PROBE_TIMEOUT_MS);
	try {
		const init = await client.connect(signal);
		const tools = init.hasTools ? await client.listTools(signal) : [];
		return {
			ok: true,
			latencyMs: Math.round(performance.now() - started),
			server: `${init.serverInfo.name} ${init.serverInfo.version}`,
			tools: tools.map((t) => ({ name: t.name, description: t.description?.slice(0, 300) })),
		};
	} catch (err) {
		return { ok: false, latencyMs: Math.round(performance.now() - started), tools: [], error: err instanceof Error ? err.message : String(err) };
	} finally {
		await client.close().catch(() => {});
	}
}

function readPiServers(agentDir: string): Record<string, McpServerSpec> {
	const path = join(agentDir, "mcp.json");
	if (!existsSync(path)) return {};
	try {
		const raw = JSON.parse(readFileSync(path, "utf8")) as { mcpServers?: Record<string, unknown> };
		const out: Record<string, McpServerSpec> = {};
		for (const [name, entry] of Object.entries(raw.mcpServers ?? {})) {
			const spec = fromPiConfig(entry);
			if (spec) out[name] = spec;
		}
		return out;
	} catch {
		return {};
	}
}

/** Enabled servers to register: Bambao's own, plus PI's mcp.json ones it does not shadow (non-PI runtimes only). */
export function forwardedServers(own: Record<string, McpServerSpec>, pi: Record<string, McpServerSpec>): Record<string, McpServerSpec> {
	const merged = { ...pi, ...own };
	return Object.fromEntries(Object.entries(merged).filter(([, spec]) => spec.enabled !== false));
}

function requireName(value: unknown): string {
	if (typeof value !== "string" || !NAME_PATTERN.test(value)) throw new Error("服务器名只能包含字母、数字、- 和 _，且不超过 48 个字符");
	return value;
}

export default definePlugin({
	name: "mcp",
	version: "0.1.0",
	async setup(ctx) {
		const store = createJsonStore<State>(join(ctx.dataDir, "servers.json"), () => ({ servers: {} }));
		await store.read();

		// Servers are handed to PI's MCP extension, which owns connections, OAuth and tool exposure.
		ctx.extension(async (pi) => {
			const { servers } = await store.read();
			// Real PI reads its own mcp.json; other runtimes only see what is registered here, so forward those too.
			const external = (pi as unknown as { bambaoExternal?: boolean }).bambaoExternal === true;
			for (const [name, spec] of Object.entries(forwardedServers(servers, external ? readPiServers(ctx.agentDir) : {}))) {
				pi.registerMcpServer(name, toPiConfig(spec) as unknown as Parameters<typeof pi.registerMcpServer>[1]);
			}
		});

		const scan = async () => {
			const existing = new Set(Object.keys((await store.read()).servers));
			const workspaces = [ctx.cwd, ...(await ctx.workspaces().catch(() => [])).map((w) => w.path)];
			return scanImports({ home: homedir(), agentDir: ctx.agentDir, codexHome: process.env.CODEX_HOME || undefined, workspaces, existing });
		};

		// Servers configured in Claude Code, Codex, OpenCode and PI on this machine; secrets masked.
		ctx.rpc("importScan", async () => publicCandidates(await scan()));

		// Re-reads the sources (the client only sends keys), so secrets never round-trip through the UI.
		ctx.rpc("importApply", async (params) => {
			const { picked, skipped } = selectImports(await scan(), parseImportKeys(params.items));
			const imported: string[] = [];
			await store.update((state) => {
				const fresh = picked.filter((p) => !state.servers[p.name]);
				imported.push(...fresh.map((p) => p.name));
				return { ...state, servers: { ...state.servers, ...Object.fromEntries(fresh.map((p) => [p.name, p.spec])) } };
			});
			if (imported.length) await ctx.reloadSessions();
			return { imported, skipped: [...skipped, ...picked.map((p) => p.name).filter((n) => !imported.includes(n))] };
		});

		ctx.rpc("list", async (): Promise<McpServerInfo[]> => {
			const { servers } = await store.read();
			const own = Object.entries(servers).map(([name, spec]) => ({ name, spec: redactSpec(spec), source: "bambao" as const }));
			const pi = Object.entries(readPiServers(ctx.agentDir))
				.filter(([name]) => !servers[name])
				.map(([name, spec]) => ({ name, spec: redactSpec(spec), source: "pi" as const }));
			return [...own, ...pi].sort((a, b) => a.name.localeCompare(b.name));
		});

		ctx.rpc("save", async (params) => {
			const name = requireName(params.name);
			const previous = params.previousName === undefined ? undefined : requireName(params.previousName);
			const spec = parseSpec(params.spec);
			await store.update((state) => {
				if (name !== previous && state.servers[name]) throw new Error(`服务器已存在：${name}`);
				const merged = mergeSpec(spec, state.servers[previous ?? name]);
				if (previous && previous !== name) delete state.servers[previous];
				state.servers[name] = merged;
				return state;
			});
			await ctx.reloadSessions();
			return null;
		});

		// Browse the MCP registry. Installing is the editor's normal save, so secrets are typed in by the user, never fetched.
		ctx.rpc("marketSearch", async (params): Promise<McpMarketPage> => {
			const registry = resolveRegistry(ctx.settings.registry);
			const query = typeof params.query === "string" ? params.query : "";
			const cursor = typeof params.cursor === "string" && params.cursor ? params.cursor : undefined;
			const page = await searchRegistry(registry, query, cursor);
			const have = new Set(Object.keys((await store.read()).servers));
			return { ...page, items: page.items.map((i) => ({ ...i, installed: have.has(i.suggestedName) })) };
		});

		ctx.rpc("toggle", async (params) => {
			const name = requireName(params.name);
			await store.update((state) => {
				const spec = state.servers[name];
				if (!spec) throw new Error(`服务器不存在：${name}`);
				spec.enabled = params.enabled !== false;
				return state;
			});
			await ctx.reloadSessions();
			return null;
		});

		ctx.rpc("delete", async (params) => {
			const name = requireName(params.name);
			await store.update((state) => {
				delete state.servers[name];
				return state;
			});
			await ctx.reloadSessions();
			return null;
		});

		ctx.rpc("probe", async (params) => {
			const { servers } = await store.read();
			if (params.spec !== undefined) {
				const prev = typeof params.name === "string" ? servers[params.name] : undefined;
				return probe(mergeSpec(parseSpec(params.spec), prev), ctx.cwd);
			}
			const name = requireName(params.name);
			const spec = servers[name] ?? readPiServers(ctx.agentDir)[name];
			if (!spec) throw new Error(`服务器不存在：${name}`);
			return probe(spec, ctx.cwd);
		});
	},
});
