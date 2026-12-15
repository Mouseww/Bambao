import type { MarketKey } from "./market-copy.ts";
import { decodeError } from "@bambao/protocol";
import { handleLoginRequired } from "../../../lib/center.ts";
import { localizeError } from "../../../lib/errors.ts";
import { useStore } from "../../../lib/store.ts";
import type { Bot, BotRuntime } from "../api.ts";

export const CATEGORIES = ["write", "research", "dev", "create", "work", "other"] as const;
export type MarketCategory = (typeof CATEGORIES)[number];

export interface MarketSummary {
	id: string;
	name: string;
	intro: string;
	image: string | null;
	hue: number | null;
	runtime: BotRuntime;
	category: MarketCategory;
	lang: string;
	featured: boolean;
	adds: number;
	version: number;
	anonymous?: boolean;
	author: { nickname: string } | null;
	source: { name: string; license: string | null } | null;
}

export interface MarketDetail extends MarketSummary {
	persona: string;
	thinking: string | null;
	note: string;
	updatedAt: string;
	origin: { url: string | null; author: string | null; license: string | null } | null;
}

export type MineState = "pending" | "listed" | "rejected" | "hidden";

export interface MineItem {
	anonymous?: boolean;
	id: string;
	name: string;
	image: string | null;
	hue: number | null;
	state: MineState;
	version: number;
	listedVersion: number;
	rejectNote: string | null;
	adds: number;
	category: MarketCategory;
	updatedAt: string;
}

export interface ListQuery {
	q: string;
	category: MarketCategory | "all";
	source: "all" | "collected" | "shared";
	sort: "hot" | "new";
	/** Chinese interface: also show English entries. */
	allLangs: boolean;
	offset: number;
}

export type MarketResult<T> = { ok: true; data: T } | { ok: false; code: string; data?: Record<string, unknown>; message?: string };

/** One call to the market on Center. Refusals come back as `{ ok: false, code }`; a missing login opens the sign-in dialog. */
export async function marketCall<T>(method: "GET" | "POST" | "DELETE", path: string, opts: { query?: Record<string, string>; body?: unknown; quiet?: boolean } = {}): Promise<MarketResult<T>> {
	const client = useStore.getState().client;
	if (!client) return { ok: false, code: "offline" };
	try {
		const { quiet, ...params } = opts;
		const r = (await client.rpc("center.market", { method, path, ...params })) as { error?: { code: string; data?: Record<string, unknown> } } | null;
		if (r && typeof r === "object" && r.error) return { ok: false, code: r.error.code, ...(r.error.data ? { data: r.error.data } : {}) };
		return { ok: true, data: r as T };
	} catch (err) {
		const raw = err instanceof Error ? err.message : String(err);
		const code = decodeError(raw)?.code;
		// A call that is only a courtesy (counting an add) never opens the sign-in dialog.
		if (code === "centerNotLoggedIn") {
			if (!opts.quiet) handleLoginRequired(raw);
			return { ok: false, code: "login" };
		}
		return { ok: false, code: code === "centerUnreachable" ? "offline" : "error", message: localizeError(raw) };
	}
}

export const listMarket = (q: ListQuery, uiLang: string) => {
	const query: Record<string, string> = { sort: q.sort, source: q.source, offset: String(q.offset), limit: "30" };
	if (q.q.trim()) query.q = q.q.trim();
	if (q.category !== "all") query.category = q.category;
	if (uiLang === "zh" && !q.allLangs) query.lang = "zh";
	return marketCall<{ items: MarketSummary[]; next: number | null }>("GET", "/api/v1/market/bots", { query });
};

export const getMarketBot = (id: string) => marketCall<MarketDetail>("GET", `/api/v1/market/bots/${id}`);
export const listMine = () => marketCall<{ items: MineItem[] }>("GET", "/api/v1/market/mine");
export const withdrawMine = (id: string) => marketCall<{ ok: true }>("DELETE", `/api/v1/market/bots/${id}`);
export const reportBot = (id: string, reason: string) => marketCall<{ ok: true }>("POST", `/api/v1/market/bots/${id}/report`, { body: { reason } });
/** Counts the add on Center. Best effort: adding to the member library never waits for it or fails because of it. */
export const countAdd = (id: string) => void marketCall("POST", `/api/v1/market/bots/${id}/add`, { quiet: true });

export interface SharePayload {
	name: string;
	intro: string;
	persona: string;
	runtime: BotRuntime;
	thinking?: string;
	hue?: number;
	image?: string;
	category: MarketCategory;
	note: string;
}

export function sharePayload(bot: Pick<Bot, "name" | "intro" | "persona" | "runtime" | "thinking" | "hue" | "image">, category: MarketCategory, note: string): SharePayload {
	const runtime = bot.runtime ?? "pi";
	return { name: bot.name, intro: bot.intro, persona: bot.persona, runtime, ...(runtime === "pi" && bot.thinking ? { thinking: bot.thinking } : {}), ...(bot.hue !== undefined ? { hue: bot.hue } : {}), ...(bot.image ? { image: bot.image } : {}), category, note };
}

// Older Center versions reject the envelope instead of silently publishing a nickname.
export const shareBody = (bot: SharePayload, anonymous: boolean) => anonymous ? { anonymous: true, bot } : { ...bot, anonymous: false };
export const shareNew = (p: SharePayload, anonymous: boolean) => marketCall<{ id: string; version: number; status: "pending" }>("POST", "/api/v1/market/bots", { body: shareBody(p, anonymous) });
export const shareUpdate = (id: string, p: SharePayload, anonymous: boolean) => marketCall<{ id: string; version: number; status: "pending" }>("POST", `/api/v1/market/bots/${id}/versions`, { body: shareBody(p, anonymous) });

const SECRET_PATTERNS: [string, RegExp][] = [
	["API key", /\bsk-[A-Za-z0-9_-]{16,}/],
	["Bearer token", /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/],
	["AWS key", /\bAKIA[0-9A-Z]{16}\b/],
	["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{30,}/],
	["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
	["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
	["phone", /(?<!\d)1[3-9]\d{9}(?!\d)/],
];

/** Where in the text something looks like a key or personal data. Center checks again; this is so the author sees it before sharing. */
export function findSecrets(text: string): { label: string; start: number; end: number }[] {
	const hits: { label: string; start: number; end: number }[] = [];
	for (const [label, re] of SECRET_PATTERNS) {
		const m = re.exec(text);
		if (m) hits.push({ label, start: m.index, end: m.index + m[0].length });
	}
	return hits.sort((a, b) => a.start - b.start);
}

/** The shared name must be free in the local library (case-insensitive), like every member name. */
export const nameTaken = (bots: readonly Bot[], name: string): boolean => bots.some((b) => b.name.toLowerCase() === name.toLowerCase());

/** `写手` taken: suggest `写手·墨白`, keeping the 24-character limit. */
export function suggestName(name: string, by: string | undefined): string {
	const tail = (by ?? "").replace(/[@\s]/g, "");
	const full = tail ? `${name}·${tail}` : `${name}2`;
	return [...full].slice(0, 24).join("");
}

/** A refusal or failure worded for the user. */
export function failText(t: (key: MarketKey) => string, r: { code: string; message?: string }): string {
	switch (r.code) {
		case "login":
			return t("loginNeed");
		case "offline":
			return t("offline");
		case "not_found":
			return t("notFound");
		case "rate_limited":
			return t("rateLimited");
		case "limit_reached":
			return t("tooMany");
		default:
			return r.message || t("failed");
	}
}
