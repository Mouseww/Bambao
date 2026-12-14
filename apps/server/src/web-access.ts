// Web access: lets a chat page (ChatGPT's MCP connector, for one) drive this machine's tools. The tunnel forwards to the
// main listener, where a request would need the owner's password; the web page cannot send that, so `/web-mcp` has a
// credential of its own, a long random token. It is accepted as a Bearer header or as a path segment (`/web-mcp/<token>`)
// for connectors that can only be given a URL. The request is then forwarded to the tool bus session opened by core.
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { type BusSession, openWebAccess, type ToolBus } from "@bambao/core";
import { AppError, type WebAccessCall, type WebAccessPatch } from "@bambao/protocol";
import { tokensEqual } from "./security.ts";

export const WEB_MCP_PATH = "/web-mcp";
const BODY_LIMIT = 8 * 1024 * 1024;
const FORWARDED_REQUEST_HEADERS = ["content-type", "accept", "mcp-protocol-version", "mcp-session-id"];
const RECENT_LIMIT = 20;
const TARGET_LIMIT = 120;
const FORWARDED_RESPONSE_HEADERS = ["content-type", "cache-control", "mcp-session-id"];

export interface WebAccessState {
	enabled: boolean;
	/** Workspace the web model may modify. */
	cwd: string;
	/** The credential a web page presents. */
	token: string;
}

/** What a call was about, for the activity list: a path, a command or a search pattern. */
export function callTarget(args: unknown): string {
	if (typeof args !== "object" || args === null) return "";
	const a = args as Record<string, unknown>;
	const v = [a.path, a.command, a.pattern].find((x) => typeof x === "string" && x !== "");
	return typeof v === "string" ? v.replace(/\s+/g, " ").slice(0, TARGET_LIMIT) : "";
}

const newToken = (): string => randomBytes(32).toString("base64url");

function parseState(raw: string): WebAccessState | undefined {
	try {
		const v = JSON.parse(raw) as Partial<WebAccessState>;
		if (typeof v.token !== "string" || v.token.length < 32) return undefined;
		return { enabled: v.enabled === true, cwd: typeof v.cwd === "string" ? v.cwd : "", token: v.token };
	} catch {
		return undefined;
	}
}

/** The token a request carries: Bearer header first, then the path segment after `/web-mcp/`. */
export function presentedToken(req: Pick<IncomingMessage, "headers" | "url">): string {
	const header = req.headers.authorization;
	if (header?.startsWith("Bearer ")) return header.slice(7);
	const pathname = (req.url ?? "").split("?")[0] ?? "";
	const prefix = `${WEB_MCP_PATH}/`;
	return pathname.startsWith(prefix) ? decodeURIComponent(pathname.slice(prefix.length).split("/")[0] ?? "") : "";
}

export function isWebMcpPath(url: string | undefined): boolean {
	const pathname = (url ?? "").split("?")[0] ?? "";
	return pathname === WEB_MCP_PATH || pathname.startsWith(`${WEB_MCP_PATH}/`);
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		size += (chunk as Buffer).length;
		if (size > BODY_LIMIT) throw new AppError("webAccessBodyTooLarge");
		chunks.push(chunk as Buffer);
	}
	return Buffer.concat(chunks);
}

/** Pass one MCP request on to a session of the tool bus (which listens on loopback only) and stream its answer back. */
export async function forwardToSession(req: IncomingMessage, res: ServerResponse, session: BusSession): Promise<void> {
	const headers: Record<string, string> = { authorization: `Bearer ${session.token}` };
	for (const name of FORWARDED_REQUEST_HEADERS) {
		const value = req.headers[name];
		if (typeof value === "string") headers[name] = value;
	}
	const hasBody = req.method !== "GET" && req.method !== "HEAD";
	const abort = new AbortController();
	res.on("close", () => abort.abort());
	const upstream = await fetch(session.url, { method: req.method, headers, body: hasBody ? new Uint8Array(await readBody(req)) : undefined, signal: abort.signal });

	const out: Record<string, string> = {};
	for (const name of FORWARDED_RESPONSE_HEADERS) {
		const value = upstream.headers.get(name);
		if (value) out[name] = value;
	}
	res.writeHead(upstream.status, { "cache-control": "no-store", ...out });
	if (!upstream.body) return void res.end();
	Readable.fromWeb(upstream.body as never).pipe(res);
}

export class WebAccess {
	private state: WebAccessState | undefined;
	private session: BusSession | undefined;
	private sessionCwd = "";
	private readonly pending = new Map<string, { name: string; target: string }>();
	private recentCalls: WebAccessCall[] = [];

	private readonly file: string;
	private readonly bus: () => Promise<ToolBus>;
	private readonly log: (message: string) => void;

	constructor(file: string, bus: () => Promise<ToolBus>, log: (message: string) => void = () => undefined) {
		this.file = file;
		this.bus = bus;
		this.log = log;
	}

	private async load(): Promise<WebAccessState> {
		if (this.state) return this.state;
		const stored = await readFile(this.file, "utf8").then(parseState, () => undefined);
		this.state = stored ?? { enabled: false, cwd: "", token: newToken() };
		if (!stored) await this.save(this.state);
		return this.state;
	}

	private async save(state: WebAccessState): Promise<void> {
		await mkdir(dirname(this.file), { recursive: true });
		const tmp = `${this.file}.tmp`;
		await writeFile(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
		await rename(tmp, this.file);
	}

	async status(): Promise<WebAccessState & { path: string; recent: WebAccessCall[] }> {
		return { ...(await this.load()), path: WEB_MCP_PATH, recent: this.recentCalls };
	}

	async configure(patch: WebAccessPatch): Promise<WebAccessState & { path: string; recent: WebAccessCall[] }> {
		const current = await this.load();
		const cwd = patch.cwd ?? current.cwd;
		if (patch.cwd !== undefined || patch.enabled === true) {
			const info = cwd ? await stat(cwd).catch(() => undefined) : undefined;
			if (!info?.isDirectory()) throw new AppError(cwd ? "webAccessBadWorkspace" : "webAccessNoWorkspace", cwd ? { path: cwd } : {});
		}
		const next: WebAccessState = { enabled: patch.enabled ?? current.enabled, cwd, token: patch.resetToken ? newToken() : current.token };
		// Opening the session first means a failure (the PI package is not installed) is reported now and never saved as "on".
		if (next.enabled) await this.ensureSession(next.cwd);
		else this.closeSession();
		await this.save(next);
		this.state = next;
		return this.status();
	}

	private closeSession(): void {
		this.session?.close();
		this.session = undefined;
		this.sessionCwd = "";
	}

	private async ensureSession(cwd: string): Promise<BusSession> {
		if (this.session && this.sessionCwd === cwd) return this.session;
		this.closeSession();
		const bus = await this.bus();
		const session = await openWebAccess(bus, cwd, (e) => this.record(e));
		this.session = session;
		this.sessionCwd = cwd;
		return session;
	}

	private record(e: Parameters<NonNullable<Parameters<typeof openWebAccess>[2]>>[0]): void {
		if (e.type === "start") {
			this.pending.set(e.toolCallId, { name: e.name, target: callTarget(e.args) });
			return;
		}
		if (e.type !== "end") return;
		const start = this.pending.get(e.toolCallId);
		this.pending.delete(e.toolCallId);
		const text = e.result.content?.find((c) => c.type === "text");
		const call: WebAccessCall = {
			at: Date.now(),
			name: e.name,
			target: start?.target ?? "",
			ok: !e.isError,
			durationMs: e.durationMs,
			...(e.isError && text && "text" in text ? { error: String(text.text).slice(0, 200) } : {}),
		};
		this.recentCalls = [call, ...this.recentCalls].slice(0, RECENT_LIMIT);
		this.log(`web-access ${call.name} ${call.ok ? "ok" : "error"} ${call.durationMs}ms`);
	}

	/** Answer a `/web-mcp` request. Everything that is not an authenticated, enabled call gets a bare 401 or 404. */
	async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const state = await this.load();
		if (!state.enabled || !state.cwd) return this.reply(res, 404, "not found");
		if (!tokensEqual(presentedToken(req), state.token)) return this.reply(res, 401, "unauthorized");

		await forwardToSession(req, res, await this.ensureSession(state.cwd));
	}

	private reply(res: ServerResponse, status: number, message: string): void {
		res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
		res.end(JSON.stringify({ error: message }));
	}

	dispose(): void {
		this.closeSession();
	}
}
