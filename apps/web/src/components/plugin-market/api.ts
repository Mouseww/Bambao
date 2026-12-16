import { decodeError, type LocalPluginDraft, type MarketInstallState, type PluginAnalysis, type PluginCategory, type PluginCapability, type PluginManifest, type PluginPublishInput } from "@bambao/protocol";
import { handleLoginRequired } from "../../lib/center.ts";
import { localizeError } from "../../lib/errors.ts";
import { call, callNewer, useStore } from "../../lib/store.ts";
import { marketCall, type MarketResult } from "../groups/market/market-api.ts";

export interface PluginSummary {
	name: string;
	displayName: string;
	description: string;
	icon: string | null;
	category: PluginCategory;
	version: string;
	installs: number;
	capabilities: PluginCapability[];
	author: { nickname: string } | null;
	updatedAt: string;
}

export interface PluginDetail extends PluginSummary {
	manifest: PluginManifest;
	analysis: PluginAnalysis;
	sha256: string;
	note: string;
	files: { path: string; bytes: number }[];
	versions: { version: string; note: string; createdAt: string }[];
}

export type MineState = "pending" | "listed" | "rejected" | "revoked" | "hidden";
export interface MinePlugin {
	name: string;
	displayName: string;
	icon: string | null;
	state: MineState;
	version: string;
	listedVersion: string | null;
	reviewNote: string | null;
	installs: number;
	updatedAt: string;
}

export const listPlugins = (q: { q: string; category: PluginCategory | "all"; offset: number }) => {
	const query: Record<string, string> = { offset: String(q.offset), limit: "30" };
	if (q.q.trim()) query.q = q.q.trim();
	if (q.category !== "all") query.category = q.category;
	return marketCall<{ items: PluginSummary[]; next: number | null }>("GET", "/api/v1/market/plugins", { query });
};
export const getPlugin = (name: string) => marketCall<PluginDetail>("GET", `/api/v1/market/plugins/${encodeURIComponent(name)}`);
export const listMinePlugins = () => marketCall<{ items: MinePlugin[] }>("GET", "/api/v1/market/mine/plugins");
export const reportPlugin = (name: string, reason: string) => marketCall<{ ok: true }>("POST", `/api/v1/market/plugins/${encodeURIComponent(name)}/report`, { body: { reason } });

/** Market plugins installed here. Undefined from a server that predates the market. */
export const installedState = () => callNewer("pluginMarket.installed", (c) => c.rpc("pluginMarket.installed", {}));
export const checkUpdates = () => call((c) => c.rpc("pluginMarket.check", {}));
export const installPlugin = (name: string, version: string) => call((c) => c.rpc("pluginMarket.install", { name, version }));
export const localDraft = (name: string) => call((c) => c.rpc("pluginMarket.local", { name }));

/** Publishes a local plugin. Refusals come back as `{ ok: false, code, data }`; a missing sign-in opens the sign-in dialog. */
export async function publishPlugin(input: PluginPublishInput): Promise<MarketResult<{ name: string; version: string; status: "pending" }>> {
	const client = useStore.getState().client;
	if (!client) return { ok: false, code: "offline" };
	try {
		const r = (await client.rpc("pluginMarket.publish", input)) as { error?: { code: string; data?: Record<string, unknown> } } | { name: string; version: string; status: "pending" };
		if (r && typeof r === "object" && "error" in r && r.error) return { ok: false, code: r.error.code, ...(r.error.data ? { data: r.error.data } : {}) };
		return { ok: true, data: r as { name: string; version: string; status: "pending" } };
	} catch (err) {
		const raw = err instanceof Error ? err.message : String(err);
		if (handleLoginRequired(raw)) return { ok: false, code: "login" };
		return { ok: false, code: decodeError(raw)?.code === "centerUnreachable" ? "offline" : "error", message: localizeError(raw) };
	}
}

export type { LocalPluginDraft, MarketInstallState };
