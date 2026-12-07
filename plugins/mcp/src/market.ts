// MCP market: the official MCP Registry (registry.modelcontextprotocol.io). Entries are untrusted remote data, so they are
// parsed defensively into ready-to-edit server specs; nothing is saved until the user confirms in the editor.
import type { McpMarketListing, McpMarketOption, McpMarketPage } from "@bambao/protocol";
import { NAME_PATTERN } from "./spec.ts";

export const DEFAULT_REGISTRY = "https://registry.modelcontextprotocol.io";
const PAGE_SIZE = 30;
const FETCH_TIMEOUT_MS = 15_000;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

export function resolveRegistry(value: unknown): string {
	if (typeof value !== "string" || !value.trim()) return DEFAULT_REGISTRY;
	let url: URL;
	try {
		url = new URL(value.trim());
	} catch {
		throw new Error("pluginSettings.mcp.registry 不是合法地址");
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("registry 必须是 http(s) 地址");
	return url.toString().replace(/\/+$/, "");
}

export function searchUrl(registry: string, query: string, cursor?: string): string {
	const params = new URLSearchParams({ limit: String(PAGE_SIZE), version: "latest" });
	if (query.trim()) params.set("search", query.trim().slice(0, 100));
	if (cursor) params.set("cursor", cursor.slice(0, 300));
	return `${registry}/v0/servers?${params}`;
}

/** `io.github.owner/some-server` becomes `some-server`: the name a user would pick for it. */
export function suggestName(registryName: string): string {
	const last = registryName.split("/").pop() ?? registryName;
	const name = last.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
	return NAME_PATTERN.test(name) ? name : "mcp-server";
}

type Input = NonNullable<McpMarketOption["inputs"]>[number];

/** Registry input definitions (env vars, headers) become blank rows the user fills in; fixed values are kept. */
function readInputs(list: Json[], kind: "env" | "header"): { values: Record<string, string>; inputs: Input[] } {
	const values: Record<string, string> = {};
	const inputs: Input[] = [];
	for (const e of list) {
		const key = str(e.name);
		if (!key) continue;
		const fixed = str(e.value);
		const templated = !!fixed && /\{[^}]+\}/.test(fixed);
		const secret = e.isSecret === true;
		const required = e.isRequired === true || secret || templated || !fixed;
		values[key] = fixed && !templated ? fixed : (str(e.default) ?? "");
		if (!fixed || templated) inputs.push({ kind, key, description: str(e.description)?.slice(0, 300), required, secret, placeholder: str(e.placeholder)?.slice(0, 80) });
	}
	return { values, inputs };
}

/** Positional and named arguments with a fixed value; undefined when a required one has to be supplied by the user. */
function readArgs(list: Json[]): string[] | undefined {
	const out: string[] = [];
	for (const a of list) {
		const value = str(a.value);
		const name = str(a.name);
		if (!value && a.isRequired === true) return undefined;
		if (a.type === "named" && name) out.push(name);
		if (value) out.push(value);
	}
	return out;
}

function remoteOption(r: Json, label: string): McpMarketOption | undefined {
	const url = str(r.url);
	if (!url || /\{[^}]+\}/.test(url) || !/^https?:\/\//.test(url)) return undefined;
	if (r.type !== "streamable-http" && r.type !== "sse") return undefined;
	const { values, inputs } = readInputs(arr(r.headers), "header");
	return { label, spec: { type: "http", url, ...(Object.keys(values).length ? { headers: values } : {}) }, inputs };
}

function packageOption(p: Json): McpMarketOption | undefined {
	const id = str(p.identifier);
	const type = str(p.registryType);
	if (!id || !type) return undefined;
	if (str(obj(p.transport).type) && obj(p.transport).type !== "stdio") return undefined;
	const version = str(p.version);
	const args = readArgs(arr(p.packageArguments));
	if (!args) return undefined;
	const { values, inputs } = readInputs(arr(p.environmentVariables), "env");
	const env = Object.keys(values).length ? values : undefined;
	if (type === "npm") return { label: "npx", spec: { type: "stdio", command: "npx", args: ["-y", version ? `${id}@${version}` : id, ...args], ...(env ? { env } : {}) }, inputs };
	if (type === "pypi") return { label: "uvx", spec: { type: "stdio", command: "uvx", args: [version ? `${id}==${version}` : id, ...args], ...(env ? { env } : {}) }, inputs };
	if (type === "oci") {
		// Variables reach the container by name only; the values travel in the process environment.
		const passthrough = Object.keys(values).flatMap((k) => ["-e", k]);
		return { label: "Docker", spec: { type: "stdio", command: "docker", args: ["run", "-i", "--rm", ...passthrough, id, ...args], ...(env ? { env } : {}) }, inputs };
	}
	return undefined;
}

export function parseListing(entry: unknown): McpMarketListing | undefined {
	const server = obj(obj(entry).server);
	const name = str(server.name);
	if (!name) return undefined;
	const options = [
		...arr(server.remotes).map((r) => remoteOption(r, "HTTP")),
		...arr(server.packages).map(packageOption),
	].filter((o): o is McpMarketOption => !!o);
	const description = str(server.description)?.slice(0, 500);
	return {
		name,
		title: str(server.title)?.slice(0, 120),
		description: description ?? "",
		version: str(server.version),
		suggestedName: suggestName(name),
		websiteUrl: str(server.websiteUrl) ?? str(obj(server.repository).url),
		options: options.map((o) => ({ ...o, spec: { ...o.spec, ...(description ? { description } : {}) } })),
	};
}

export function parseSearch(json: unknown): McpMarketPage {
	const root = obj(json);
	const seen = new Set<string>();
	const items: McpMarketListing[] = [];
	for (const entry of Array.isArray(root.servers) ? root.servers : []) {
		const item = parseListing(entry);
		if (!item || item.options.length === 0 || seen.has(item.name)) continue;
		seen.add(item.name);
		items.push(item);
	}
	return { items, nextCursor: str(obj(root.metadata).nextCursor) };
}

export async function searchRegistry(registry: string, query: string, cursor?: string): Promise<McpMarketPage> {
	let res: Response;
	try {
		res = await fetch(searchUrl(registry, query, cursor), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: "application/json", "user-agent": "bambao" } });
	} catch (err) {
		throw new Error(`无法连接 MCP 市场：${err instanceof Error ? err.message : err}`);
	}
	if (!res.ok) throw new Error(`MCP 市场返回 ${res.status}`);
	return parseSearch(await res.json());
}
