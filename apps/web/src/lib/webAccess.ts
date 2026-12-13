import type { WebAccessView } from "@bambao/protocol";

const MASK = "••••••••";

/** The address to paste into ChatGPT; with `mask` the token is hidden. */
export function connectorUrl(view: Pick<WebAccessView, "tunnelUrl" | "path" | "token">, mask = false): string {
	const base = (view.tunnelUrl ?? "").replace(/\/+$/, "");
	return `${base}${view.path}/${mask ? MASK : view.token}/mcp`;
}
