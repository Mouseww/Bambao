/**
 * Relay addresses of the user's own gateways, used while 出口代理 is on. Each gateway has its own path, so a request
 * can only go where that gateway really lives: most gateway URLs end in the same `/v1`, and telling them apart by path
 * sent one gateway's requests (and its key) to another.
 */
const GATEWAY_PREFIX = "/__gateway/";

interface GatewayAddress {
	id: string;
	format: string;
	baseUrl: string;
	enabled?: boolean;
}

/** The address PI calls directly; mirrors `normalizeProviderBaseUrl` in `packages/gateway` (Anthropic's SDK adds `/v1` itself). */
export function directBaseUrl(g: Pick<GatewayAddress, "format" | "baseUrl">): string {
	const trimmed = g.baseUrl.replace(/\/+$/, "");
	return g.format === "anthropic-messages" ? trimmed.replace(/\/v1$/i, "") : trimmed;
}

/** The same gateway through the relay at `relayBaseUrl`. */
export function relayedBaseUrl(relayBaseUrl: string, id: string): string {
	return `${relayBaseUrl}${GATEWAY_PREFIX}${encodeURIComponent(id)}`;
}

/** Real address of an enabled gateway; undefined when it is gone or switched off. */
export function gatewayAddress(gateways: readonly GatewayAddress[], id: string): string | undefined {
	const g = gateways.find((x) => x.id === id && x.enabled !== false && x.baseUrl);
	return g && directBaseUrl(g);
}

/** Matches a request path (no query) made to a gateway's relay address; undefined for any other path. */
export function matchGatewayRoute(path: string): { id: string; rest: string } | undefined {
	if (!path.startsWith(GATEWAY_PREFIX)) return undefined;
	const tail = path.slice(GATEWAY_PREFIX.length);
	const slash = tail.indexOf("/");
	const raw = slash === -1 ? tail : tail.slice(0, slash);
	const rest = slash === -1 ? "/" : tail.slice(slash);
	try {
		return { id: decodeURIComponent(raw), rest };
	} catch {
		return { id: raw, rest };
	}
}
