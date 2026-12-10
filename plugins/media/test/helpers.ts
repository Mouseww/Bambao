import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { MediaService } from "../src/service.ts";
import type { MediaProvider } from "../src/types.ts";

export interface Seen {
	method: string;
	url: string;
	headers: IncomingMessage["headers"];
	body: Buffer;
}

export type Handler = (req: Seen, res: ServerResponse) => void;

export async function fakeServer(handler: Handler): Promise<{ url: string; seen: Seen[]; close: () => Promise<void> }> {
	const seen: Seen[] = [];
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c: Buffer) => chunks.push(c));
		req.on("end", () => {
			const s: Seen = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks) };
			seen.push(s);
			handler(s, res);
		});
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const port = (server.address() as AddressInfo).port;
	return { url: `http://127.0.0.1:${port}`, seen, close: () => new Promise((r) => (server.closeAllConnections(), server.close(() => r()))) };
}

export const sendJson = (res: ServerResponse, body: unknown, status = 200) => {
	res.writeHead(status, { "Content-Type": "application/json" });
	res.end(JSON.stringify(body));
};

export const PNG_B64 = Buffer.from("fake-png-bytes").toString("base64");

export const provider = (over: Partial<MediaProvider> & Pick<MediaProvider, "baseUrl" | "protocol">): MediaProvider => ({
	id: "p1",
	name: "Test",
	auth: { type: "native" },
	apiKey: "sk-test-key-1234",
	models: [],
	...over,
});

export const newService = (dir: string, extra: Partial<ConstructorParameters<typeof MediaService>[0]> = {}) => new MediaService({ dir, pollMs: 5, ...extra });
