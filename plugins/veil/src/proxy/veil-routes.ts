/**
 * Native routing for the external runtimes (docs/runtime-parity-impl-plan.md 2.V).
 *
 * A runtime launched with 隐私面罩 on points its provider base URL at `<relay>/__veil/<key>`; the relay strips that
 * prefix and forwards the rest of the path to the matching upstream below. Mirrors `VEIL_UPSTREAMS` in
 * `packages/core/src/agent/launch-policy.ts` (plugins cannot import core): keep the two tables in step.
 */
export const VEIL_UPSTREAMS = {
	anthropic: "https://api.anthropic.com",
	"chatgpt-codex": "https://chatgpt.com/backend-api/codex",
	openai: "https://api.openai.com/v1",
} as const;
export type VeilUpstreamKey = keyof typeof VEIL_UPSTREAMS;

/** Path prefix of a native veil route. */
export const VEIL_PREFIX = "/__veil/";

/** Per-key upstream replacement, for tests. */
export type VeilUpstreamOverride = Readonly<Partial<Record<VeilUpstreamKey, string>>>;

/** A `/__veil/<key>/...` request: `upstream` is null when the key is unknown. */
export interface VeilRoute {
	key: string;
	upstream: string | null;
	/** Path after `/__veil/<key>`, always starting with `/`. */
	rest: string;
}

const isVeilKey = (key: string): key is VeilUpstreamKey => Object.hasOwn(VEIL_UPSTREAMS, key);

/** Matches a bare request path (no query) against the native routes; undefined when it is not one. */
export function matchVeilRoute(path: string, override: VeilUpstreamOverride = {}): VeilRoute | undefined {
	if (!path.startsWith(VEIL_PREFIX)) return undefined;
	const tail = path.slice(VEIL_PREFIX.length);
	const slash = tail.indexOf("/");
	const key = slash === -1 ? tail : tail.slice(0, slash);
	const rest = slash === -1 ? "/" : tail.slice(slash);
	const upstream = isVeilKey(key) ? (override[key] ?? VEIL_UPSTREAMS[key]) : null;
	return { key, upstream, rest };
}
