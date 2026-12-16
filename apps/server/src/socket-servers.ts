import { WebSocketServer } from "ws";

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
