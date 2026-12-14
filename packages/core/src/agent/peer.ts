// Working on another machine's files: the session runs here with this machine's model login, while the files and
// commands it uses are served by the other machine's MCP endpoint (the same endpoint a chat web page drives). This
// file holds the pure rules; the runtimes apply them when they start.
import { AppError, type PeerGrant, type RuntimeKind } from "@bambao/protocol";
import type { PeerAccess } from "./types.ts";

/** Runtimes that can be pointed at an MCP endpoint and told to leave their own file and command tools out. */
const PEER_RUNTIMES: ReadonlySet<RuntimeKind> = new Set(["claude-code", "codex"]);

/** Checks a grant that came over the wire and turns it into what a session gets. */
export function peerFromGrant(grant: PeerGrant | undefined, kind: RuntimeKind | undefined): PeerAccess | undefined {
	if (!grant) return undefined;
	if (!kind || !PEER_RUNTIMES.has(kind)) throw new AppError("generic");
	const name = typeof grant.name === "string" ? grant.name.trim() : "";
	let url: URL | undefined;
	try {
		url = new URL(grant.url);
	} catch {
		url = undefined;
	}
	if (!name || !url || (url.protocol !== "https:" && url.protocol !== "http:") || typeof grant.token !== "string" || !grant.token) throw new AppError("generic");
	return { name, url: url.toString(), token: grant.token };
}

/** MCP server name the other machine goes by; also the prefix of its tool names inside the agent. */
export const PEER_MCP_SERVER = "peer";

/** What the agent is told, so it reaches for the other machine's tools instead of looking for files here. */
export function peerInstructions(peer: PeerAccess): string {
	if (!peer.url) return `The files and commands of this chat were on ${peer.name}, which is no longer connected. You have no file or command tools now; say so if asked to touch files.`;
	return `All files and commands of this chat are on ${peer.name}, not on the machine you run on. Use only the tools of the "${PEER_MCP_SERVER}" MCP server (read, ls, find, grep, edit, write and the shell) for them; the paths are ${peer.name}'s paths.`;
}

/** Claude Code's tool switches: with a peer, only the tools that do not touch this disk stay. */
export function ccToolSwitches(peer: PeerAccess | undefined, native: readonly string[], keptWithPeer: readonly string[]): { tools: string[]; disallowed: string[] } {
	const base = ["Task", "Agent"];
	if (!peer) return { tools: [...native], disallowed: base };
	return { tools: [...keptWithPeer], disallowed: [...base, ...native.filter((n) => !keptWithPeer.includes(n))] };
}
