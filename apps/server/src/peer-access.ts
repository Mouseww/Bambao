// Lending this machine's files and commands to a chat that runs on another machine (it keeps that machine's model
// login, see core/agent/peer.ts). Each grant is one folder, one chat and one token; every call is decided by the chat's own
// permission gate (`guard`), so approvals show up in this machine's UI. A chat that is reopened after a restart gets
// the same token back (the other machine's agent still holds it), so the tokens are kept in a private file until the chat
// is deleted. Requests arrive on `/peer-mcp`, through the LAN address or the tunnel.
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type BeforeCall, type BusSession, openWebAccess, type ToolBus } from "@bambao/core";
import { AppError } from "@bambao/protocol";
import { tokensEqual } from "./security.ts";
import { forwardToSession } from "./web-access.ts";

export const PEER_MCP_PATH = "/peer-mcp";
export const MAX_GRANTS = 32;

interface Grant {
	id: string;
	token: string;
	cwd: string;
	session: BusSession;
}

export function isPeerMcpPath(url: string | undefined): boolean {
	const pathname = (url ?? "").split("?")[0] ?? "";
	return pathname === PEER_MCP_PATH || pathname.startsWith(`${PEER_MCP_PATH}/`);
}

/** Bearer header first, then the path segment after `/peer-mcp/`. */
export function peerToken(req: Pick<IncomingMessage, "headers" | "url">): string {
	const header = req.headers.authorization;
	if (header?.startsWith("Bearer ")) return header.slice(7);
	const pathname = (req.url ?? "").split("?")[0] ?? "";
	const prefix = `${PEER_MCP_PATH}/`;
	return pathname.startsWith(prefix) ? decodeURIComponent(pathname.slice(prefix.length).split("/")[0] ?? "") : "";
}

export class PeerAccessHub {
	private readonly grants = new Map<string, Grant>();
	private tokens = new Map<string, string>();
	private loaded = false;
	private readonly bus: () => Promise<ToolBus>;
	private readonly log: (message: string) => void;
	private readonly opener: typeof openWebAccess;
	private readonly file: string | undefined;

	constructor(bus: () => Promise<ToolBus>, log: (message: string) => void = () => undefined, opener: typeof openWebAccess = openWebAccess, file?: string) {
		this.bus = bus;
		this.log = log;
		this.opener = opener;
		this.file = file;
	}

	get size(): number {
		return this.grants.size;
	}

	private async load(): Promise<void> {
		if (this.loaded) return;
		this.loaded = true;
		if (!this.file) return;
		try {
			const raw = JSON.parse(await readFile(this.file, "utf8")) as Record<string, unknown>;
			this.tokens = new Map(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length >= 32));
		} catch {
			this.tokens = new Map();
		}
	}

	private async save(): Promise<void> {
		if (!this.file) return;
		await mkdir(dirname(this.file), { recursive: true });
		const tmp = `${this.file}.tmp`;
		await writeFile(tmp, JSON.stringify(Object.fromEntries(this.tokens), null, 2), { mode: 0o600 });
		await rename(tmp, this.file);
	}

	/** Opens the grant of one chat; a known id gets its old token back. `guard` decides every call. */
	async open(id: string, cwd: string, guard: BeforeCall): Promise<{ token: string }> {
		await this.load();
		if (!this.grants.has(id) && this.grants.size >= MAX_GRANTS) throw new AppError("peerLimit");
		const info = await stat(cwd).catch(() => undefined);
		if (!info?.isDirectory()) throw new AppError("webAccessBadWorkspace", { path: cwd });
		this.grants.get(id)?.session.close();
		const token = this.tokens.get(id) ?? randomBytes(32).toString("base64url");
		const session = await this.opener(
			await this.bus(),
			cwd,
			(e) => {
				if (e.type === "end") this.log(`peer-access ${id.slice(0, 13)} ${e.name} ${e.isError ? "error" : "ok"}`);
			},
			id,
			guard,
		);
		this.grants.set(id, { id, token, cwd, session });
		if (this.tokens.get(id) !== token) {
			this.tokens.set(id, token);
			await this.save();
		}
		return { token };
	}

	/** Ends the grant for good: the chat is gone, so its token must not work again. */
	async close(id: string): Promise<boolean> {
		await this.load();
		const grant = this.grants.get(id);
		grant?.session.close();
		this.grants.delete(id);
		const known = this.tokens.delete(id);
		if (known) await this.save();
		return Boolean(grant) || known;
	}

	/** Answers a `/peer-mcp` request; anything without a live grant's token gets a bare 401. */
	async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const given = peerToken(req);
		const grant = given ? [...this.grants.values()].find((g) => tokensEqual(given, g.token)) : undefined;
		if (!grant) {
			res.writeHead(401, { "content-type": "application/json", "cache-control": "no-store" });
			return void res.end(JSON.stringify({ error: "unauthorized" }));
		}
		await forwardToSession(req, res, grant.session);
	}

	/** Stops serving (the server is shutting down); the tokens stay, so the chats work again when reopened. */
	dispose(): void {
		for (const g of this.grants.values()) g.session.close();
		this.grants.clear();
	}
}
