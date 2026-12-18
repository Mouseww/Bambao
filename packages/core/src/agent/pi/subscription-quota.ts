// Live plan allowance of a signed-in subscription: how much of each rolling window is used and when it resets.
// Each vendor exposes this on an endpoint its own CLI reads with the same OAuth token; a vendor without a known
// endpoint reports `supported: false` rather than a guess. Nothing is cached here: the UI asks when it wants fresh numbers.
import type { SubscriptionQuota, SubscriptionQuotaWindow } from "@bambao/protocol";
import { codeAssistCall, parseApiKey } from "./gemini-cli/oauth.ts";

type FetchFn = typeof fetch;

export interface QuotaSource {
	/** The current (refreshed) access token or API-key string PI would send for this provider. */
	getAuth(providerId: string): Promise<{ auth: { apiKey?: string } } | undefined>;
}

/** A token taken straight from a stored credential, for asking about an account that is not the current one. */
export function tokenOf(credential: { type?: string; access?: string; key?: string } | undefined): string | undefined {
	if (!credential) return undefined;
	return credential.type === "oauth" ? credential.access : credential.key;
}

/** Reads an allowance with a token Bambao already has (another account's stored credential). */
export async function readQuotaWithToken(provider: string, token: string, fetchFn: FetchFn = fetch): Promise<SubscriptionQuota> {
	const base = { provider, fetchedAt: new Date().toISOString() };
	const fetcher = FETCHERS[provider];
	if (!fetcher) return { ...base, supported: false, windows: [] };
	try {
		return { ...base, supported: true, ...(await fetcher(token, fetchFn, AbortSignal.timeout(TIMEOUT_MS))) };
	} catch (err) {
		return { ...base, supported: true, windows: [], error: err instanceof Error ? err.message : String(err) };
	}
}

/**
 * Whether a provider error means the account's allowance is gone, not a transient failure. The vendors answer a spent
 * plan with 429 and a specific body: Anthropic says "usage limit", OpenAI "usage limit / quota", Copilot "rate limit".
 * A bare 429 without such words is left alone, since it may be a short throttle that clears by itself.
 */
export function isQuotaExhaustedError(message: string | undefined): boolean {
	if (!message) return false;
	return /usage limit|usage_limit|exceeded.{0,40}(quota|limit)|rate limit exceeded|insufficient_quota|quota exceeded|已用完|额度(已|不足)/i.test(message);
}

const TIMEOUT_MS = 15_000;

interface Fetcher {
	(token: string, fetchFn: FetchFn, signal: AbortSignal): Promise<Pick<SubscriptionQuota, "plan" | "windows">>;
}

function clamp(n: number): number {
	return Math.max(0, Math.min(100, Math.round(n * 10) / 10));
}

function isoOrUndefined(v: unknown): string | undefined {
	if (typeof v === "number" && Number.isFinite(v)) return new Date(v * 1000).toISOString();
	if (typeof v === "string" && !Number.isNaN(Date.parse(v))) return new Date(v).toISOString();
	return undefined;
}

async function getJson(url: string, headers: Record<string, string>, fetchFn: FetchFn, signal: AbortSignal): Promise<unknown> {
	const res = await fetchFn(url, { headers: { accept: "application/json", ...headers }, signal });
	if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
	return res.json();
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** Claude Pro/Max: five-hour and weekly utilisation. */
export const anthropicQuota: Fetcher = async (token, fetchFn, signal) => {
	const body = rec(await getJson("https://api.anthropic.com/api/oauth/usage", { authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" }, fetchFn, signal));
	const labels: [string, string][] = [
		["five_hour", "5 小时"],
		["seven_day", "每周"],
		["seven_day_opus", "每周 Opus"],
		["seven_day_sonnet", "每周 Sonnet"],
	];
	const windows: SubscriptionQuotaWindow[] = [];
	for (const [key, label] of labels) {
		const w = rec(body[key]);
		if (typeof w.utilization !== "number") continue;
		const resetsAt = isoOrUndefined(w.resets_at);
		windows.push({ id: key, label, usedPercent: clamp(w.utilization), ...(resetsAt ? { resetsAt } : {}) });
	}
	return { windows };
};

/** The ChatGPT account id sits in the access token's claims. */
function chatgptAccountId(token: string): string | undefined {
	try {
		const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
		const id = rec(claims["https://api.openai.com/auth"]).chatgpt_account_id;
		return typeof id === "string" ? id : undefined;
	} catch {
		return undefined;
	}
}

function windowLabel(seconds: unknown, fallback: string): string {
	if (typeof seconds !== "number" || seconds <= 0) return fallback;
	const hours = seconds / 3600;
	if (hours < 24) return `${Math.round(hours)} 小时`;
	return hours >= 24 * 6 ? "每周" : `${Math.round(hours / 24)} 天`;
}

/** ChatGPT / Codex plans: primary and secondary rate-limit windows. */
export const codexQuota: Fetcher = async (token, fetchFn, signal) => {
	const account = chatgptAccountId(token);
	const body = rec(await getJson("https://chatgpt.com/backend-api/wham/usage", { authorization: `Bearer ${token}`, ...(account ? { "chatgpt-account-id": account } : {}) }, fetchFn, signal));
	const limit = rec(body.rate_limit);
	const windows: SubscriptionQuotaWindow[] = [];
	for (const [key, fallback] of [["primary_window", "短周期"], ["secondary_window", "每周"]] as const) {
		const w = rec(limit[key]);
		if (typeof w.used_percent !== "number") continue;
		const resetsAt = isoOrUndefined(w.reset_at) ?? (typeof w.reset_after_seconds === "number" ? new Date(Date.now() + w.reset_after_seconds * 1000).toISOString() : undefined);
		windows.push({ id: key, label: windowLabel(w.limit_window_seconds, fallback), usedPercent: clamp(w.used_percent), ...(resetsAt ? { resetsAt } : {}) });
	}
	return { ...(typeof body.plan_type === "string" ? { plan: body.plan_type } : {}), windows };
};

/** Gemini CLI: one bucket per model on Code Assist, remaining as a fraction. */
export const geminiQuota: Fetcher = async (apiKey, fetchFn, signal) => {
	const { token, projectId } = parseApiKey(apiKey);
	const reply = await codeAssistCall<{ buckets?: { modelId?: string; remainingFraction?: number; resetTime?: string }[] }>("retrieveUserQuota", token, { project: projectId }, fetchFn, signal);
	const windows: SubscriptionQuotaWindow[] = [];
	for (const b of reply.buckets ?? []) {
		if (!b.modelId || b.modelId.endsWith("_vertex") || typeof b.remainingFraction !== "number") continue;
		const resetsAt = isoOrUndefined(b.resetTime);
		windows.push({ id: b.modelId, label: b.modelId, usedPercent: clamp((1 - b.remainingFraction) * 100), ...(resetsAt ? { resetsAt } : {}) });
	}
	return { windows };
};

const FETCHERS: Record<string, Fetcher> = {
	anthropic: anthropicQuota,
	"openai-codex": codexQuota,
	openai: codexQuota,
	"google-gemini-cli": geminiQuota,
};

export function quotaSupported(provider: string): boolean {
	return provider in FETCHERS;
}

/** Reads one vendor's live allowance. Never throws: a failure comes back as `error`. */
export async function readQuota(source: QuotaSource, provider: string, fetchFn: FetchFn = fetch): Promise<SubscriptionQuota> {
	const fetcher = FETCHERS[provider];
	const base = { provider, fetchedAt: new Date().toISOString() };
	if (!fetcher) return { ...base, supported: false, windows: [] };
	const signal = AbortSignal.timeout(TIMEOUT_MS);
	try {
		const token = (await source.getAuth(provider))?.auth.apiKey;
		if (!token) return { ...base, supported: true, windows: [], error: "未登录或登录已失效，请重新登录。" };
		return { ...base, supported: true, ...(await fetcher(token, fetchFn, signal)) };
	} catch (err) {
		return { ...base, supported: true, windows: [], error: err instanceof Error ? err.message : String(err) };
	}
}
