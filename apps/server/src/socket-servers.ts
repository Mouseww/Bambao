import type { ServerFrame, SubagentRun } from "@bambao/protocol";
import { type WebSocket, WebSocketServer } from "ws";

export interface SocketServers {
	/** For clients on this machine (the desktop app, a browser on localhost). */
	local: WebSocketServer;
	/** For everyone else (LAN, tunnel, share guests). */
	remote: WebSocketServer;
}

/**
 * Two WebSocket servers that differ only in compression.
 *
 * permessage-deflate pays off on a slow link: conversations are JSON text and shrink several times over. Small frames
 * (streamed deltas, acks) are sent as they are, where compressing would cost more time than it saves bytes.
 *
 * On this machine it buys nothing and costs a lot: with it on, every frame of the socket, heartbeats included, queues
 * behind zlib, and zlib runs on the libuv threadpool shared with disk and DNS work. When that pool is busy (an agent
 * reading a large repository, a slow DNS lookup) pongs were held back long enough for a healthy local connection to be
 * declared dead. So local clients never negotiate it.
 */
export function createSocketServers(options: { maxPayload: number }): SocketServers {
	return {
		local: new WebSocketServer({ noServer: true, maxPayload: options.maxPayload, perMessageDeflate: false }),
		remote: new WebSocketServer({
			noServer: true,
			maxPayload: options.maxPayload,
			perMessageDeflate: {
				threshold: 1024,
				zlibDeflateOptions: { level: 6, memLevel: 8 },
				concurrencyLimit: 8,
			},
		}),
	};
}

/**
 * A client that did not say it takes `subagents_patch` (an app released before it) gets the whole list in its place.
 * Undefined for every other frame: that one goes to everybody as it is.
 */
export function asWholeList(frame: ServerFrame, runs: (sessionId: string) => SubagentRun[]): ServerFrame | undefined {
	if (frame.type !== "event" || frame.event.type !== "subagents_patch") return undefined;
	return { type: "event", sessionId: frame.sessionId, event: { type: "subagents_update", runs: runs(frame.sessionId) } };
}

/**
 * Most a client may fall behind before it is cut off. Frames it has not taken wait in this process's memory, so a viewer
 * on a slow link or a frozen page would otherwise grow the server until it dies. Cut off, it reconnects and reloads.
 */
export const MAX_BACKLOG = 64 * 1024 * 1024;

/** Sends `data` unless the client is too far behind, in which case its socket is ended. False when nothing was sent. */
export function sendOrDrop(ws: Pick<WebSocket, "bufferedAmount" | "send" | "terminate">, data: string, limit = MAX_BACKLOG): boolean {
	if (ws.bufferedAmount > limit) {
		console.warn(`[prometheus] 客户端积压 ${Math.round(ws.bufferedAmount / 1e6)}MB 未接收，已断开让它重连`);
		ws.terminate();
		return false;
	}
	ws.send(data);
	return true;
}
