// How a chat that runs on another machine reaches this machine's files: the server lends one folder per chat through an
// MCP endpoint. The server implements this (it owns the listener and the tunnel); core only asks.
import type { BeforeCall } from "../bus/tool-bus.ts";

export interface PeerLender {
	/**
	 * Opens the grant of one chat. The same `id` gives the same token again (a chat opened after a restart keeps working);
	 * `guard` decides every call, so approvals go to the chat's own permission gate. `reach` is the other machine's address.
	 */
	open(opts: { id: string; cwd: string; reach: string; guard: BeforeCall }): Promise<{ token: string; url: string }>;
	/** Ends the grant for good (the chat was deleted). */
	close(id: string): void;
}
