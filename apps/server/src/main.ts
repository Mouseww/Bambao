import "./legacy-env.ts";
import "./node-exe.ts";
import "./proxy-env.ts";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { hostname } from "node:os";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { builtinPlugins } from "@bambao/builtin-plugins";
import { DEFAULT_LAN_PORT, isShareIdentity, isShareToken, BambaoHost } from "@bambao/core";
import { AppError, type ClientFrame, encodeBinaryFrame, encodeError, type Identity, type NetworkPatch, type NetworkStatus, PROTOCOL_VERSION, type RuntimeEnv, type ServerFrame, type ShareGrantView, type WebAccessPatch, type WebAccessView } from "@bambao/protocol";
import { WebSocket } from "ws";
import {
	type Access,
	accessFor,
	checkPasswordRules,
	hashPassword,
	isForwarded,
	isLoopbackSocket,
	lanAddresses,
	LoginLimiter,
	networkRequestAllowed,
	hostAllowed,
	newSecret,
	normalizeHosts,
	signSession,
	verifyPassword,
	verifySession,
} from "./network.ts";
import { actors, type CredentialResult, mayReceive } from "./auth.ts";
import { listenReachable } from "./listen.ts";
import { isLoopbackAddress, originAllowed, parseCookies, tokensEqual } from "./security.ts";
import { defaultWebRoot, serveStatic } from "./static.ts";
import { FixedTunnel } from "./fixed-tunnel.ts";
import { QuickTunnel } from "./tunnel.ts";
import { asWholeList, createSocketServers, sendOrDrop } from "./socket-servers.ts";
import { watchStalls } from "./stall-watch.ts";
import { ShellUpdate } from "./shell-update.ts";
import { pickPeerBase } from "./peer-address.ts";
import { PeerAccessHub, isPeerMcpPath, PEER_MCP_PATH } from "./peer-access.ts";
import { isWebMcpPath, WebAccess } from "./web-access.ts";

const HOST = process.env.BAMBAO_HOST ?? "127.0.0.1";
const PORT = Number(process.env.BAMBAO_PORT ?? 7420);
/** Where the desktop app's previous server was: taking the same port again lets the open page simply reconnect. Only a wish, for a system-chosen port. */
const PREFERRED_PORT = PORT === 0 ? Number(process.env.BAMBAO_PREFERRED_PORT) || 0 : 0;
const TOKEN = process.env.BAMBAO_TOKEN ?? "";
const WEB_ROOT = process.env.BAMBAO_WEB_ROOT ?? defaultWebRoot(dirname(fileURLToPath(import.meta.url)));
const EXTRA_ORIGINS = new Set((process.env.BAMBAO_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean));
const AUTH_TIMEOUT_MS = 15_000;
/** Protocol-level ping interval; a client that never answers the next one is dropped so it can reconnect cleanly. */
const HEARTBEAT_MS = 25_000;
const MAX_FRAME_BYTES = 32 * 1024 * 1024;
const COOKIE = "prometheus_token";
/** An operator who binds a non-loopback HOST manages exposure themselves; a token on loopback (the desktop app) still allows these settings. */
const MANAGED = !isLoopbackAddress(HOST);

if (!isLoopbackAddress(HOST) && !TOKEN) {
	console.error(`[prometheus] 监听非回环地址 ${HOST} 时必须设置 BAMBAO_TOKEN，已拒绝启动`);
	process.exit(1);
}
if (TOKEN && TOKEN.length < 16) {
	console.error("[prometheus] BAMBAO_TOKEN 至少需要 16 个字符");
	process.exit(1);
}

type Kind = "main" | "network";

interface Client {
	id: string;
	ws: WebSocket;
	authed: boolean;
	sessions: Set<string>;
	access: Access;
	kind: Kind;
	/** Plugin topics this client watches, as `<plugin>\0<topic>`. */
	watches: Set<string>;
	/** Set for a share guest; absent means the machine's own user. */
	identity?: Identity;
	/** The client takes `subagents_patch`; others get the whole list of runs instead. */
	patches?: boolean;
}

const clients = new Set<Client>();
/** Set once the server is on its way out. */
let stopping = false;
const SHUTDOWN_LIMIT_MS = 10_000;
/** A client further behind than this misses droppable stream messages (video frames) until it catches up. */
const STREAM_BACKLOG = 2 * 1024 * 1024;
const MAX_WATCHES = 64;
const watchKey = (plugin: string, topic: string) => `${plugin}\0${topic}`;

function publishPluginEvent(plugin: string, topic: string, data: unknown, options?: { binary?: Uint8Array; droppable?: boolean }): void {
	const key = watchKey(plugin, topic);
	let text: string | undefined;
	let bytes: Uint8Array | undefined;
	for (const c of clients) {
		if (!c.authed || !c.watches.has(key) || c.ws.readyState !== WebSocket.OPEN) continue;
		if (options?.droppable && c.ws.bufferedAmount > STREAM_BACKLOG) continue;
		if (options?.binary) {
			bytes ??= encodeBinaryFrame({ type: "plugin.event", plugin, topic, data }, options.binary);
			c.ws.send(bytes, { binary: true, compress: false });
		} else {
			text ??= JSON.stringify({ type: "plugin.event", plugin, topic, data } satisfies ServerFrame);
			sendOrDrop(c.ws, text);
		}
	}
}

/** Tells the plugin how many clients watch the topic now. */
function reportWatchers(key: string): void {
	let count = 0;
	for (const c of clients) if (c.authed && c.watches.has(key)) count++;
	const [plugin = "", topic = ""] = key.split("\0");
	host.runtime.plugins.setWatchers(plugin, topic, count);
}

function send(client: Client, frame: ServerFrame): void {
	if (client.ws.readyState === WebSocket.OPEN) sendOrDrop(client.ws, JSON.stringify(frame));
}

/** Sends to the signed-in clients that may answer for the session: local ones, and guests whose grant allows it. */
function broadcastToActors(frame: ServerFrame, sessionId: string): void {
	const data = JSON.stringify(frame);
	for (const c of actors(clients, (grantId) => host.shares.mayRespond(grantId, sessionId))) {
		if (c.ws.readyState === WebSocket.OPEN) sendOrDrop(c.ws, data);
	}
}

function broadcast(frame: ServerFrame, sessionId?: string): void {
	const data = JSON.stringify(frame);
	let whole: string | undefined;
	for (const c of clients) {
		if (!c.authed || c.ws.readyState !== WebSocket.OPEN) continue;
		if (sessionId && !c.sessions.has(sessionId)) continue;
		// Checked per frame, not at subscribe time only: a grant can be narrowed or revoked while the guest is connected.
		if (!mayReceive(c.identity, sessionId, frame.type, (grantId, id) => host.shares.maySee(grantId, id))) continue;
		if (!c.patches) {
			const older = whole ?? asWholeList(frame, (id) => host.subagentsOf(id));
			if (older) {
				whole = typeof older === "string" ? older : JSON.stringify(older);
				sendOrDrop(c.ws, whole);
				continue;
			}
		}
		sendOrDrop(c.ws, data);
	}
}

const host = await BambaoHost.create({
	dataDir: process.env.BAMBAO_HOME,
	cwd: process.env.BAMBAO_CWD,
	builtinPlugins,
	// Lends a folder of this machine to a chat whose agent runs on another machine; built when the first chat needs it.
	peers: {
		open: async ({ id, cwd, reach, guard }) => {
			const status = networkStatus(false);
			const base = pickPeerBase({ ...(status.tunnel.url ? { tunnelUrl: status.tunnel.url } : {}), domains: status.allowedHosts, lanAddresses: status.addresses, lanPort: status.port, localPort: status.localPort }, reach);
			if (!base) throw new AppError("peerNoAddress");
			const { token } = await peerAccess.open(id, cwd, guard);
			return { token, url: `${base}${PEER_MCP_PATH}` };
		},
		close: (id) => void peerAccess.close(id),
	},
	listener: {
		event: (sessionId, event) => broadcast({ type: "event", sessionId, event }, sessionId),
		uiRequest: (sessionId, request) =>
			request.method === "permission" ? broadcastToActors({ type: "ui.request", sessionId, request }, sessionId) : broadcast({ type: "ui.request", sessionId, request }, sessionId),
		uiResolved: (sessionId, requestId) => broadcastToActors({ type: "ui.resolved", sessionId, requestId }, sessionId),
		sessionsChanged: () => broadcast({ type: "sessions.changed" }),
		gatewaysChanged: () => broadcast({ type: "gateways.changed" }),
		devicesChanged: () => broadcast({ type: "devices.changed" }),
		pluginsChanged: () => broadcast({ type: "plugins.changed" }),
		pluginNotify: (plugin) => broadcast({ type: "plugin.notify", plugin }),
		pluginEvent: publishPluginEvent,
	},
});

const config = host.runtime.config;
const quickTunnel = new QuickTunnel(config.dataDir);
const fixedTunnel = new FixedTunnel(config.dataDir, () => host.tunnelConfig());
const webAccess = new WebAccess(join(host.runtime.dataDir, "web-access.json"), () => host.toolBus(), (m) => console.info(m));
const peerAccess = new PeerAccessHub(() => host.toolBus(), (m) => console.info(m), undefined, join(host.runtime.dataDir, "peer-grants.json"));

/** Web access as the settings page sees it: the stored state, recent calls and the tunnel address. */
async function webAccessView(patch?: WebAccessPatch): Promise<WebAccessView> {
	const status = patch ? await webAccess.configure(patch) : await webAccess.status();
	return { ...status, tunnelUrl: tunnel.status().url };
}

/** Only the patch fields a client may send; anything else is dropped. */
function webAccessPatch(body: Partial<WebAccessPatch>): WebAccessPatch {
	return {
		...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
		...(typeof body.cwd === "string" ? { cwd: body.cwd } : {}),
		...(body.resetToken === true ? { resetToken: true } : {}),
	};
}
/** The tunnel in use: whichever was started last. */
let tunnel: QuickTunnel | FixedTunnel = quickTunnel;
process.on("exit", () => {
	quickTunnel.stop();
	fixedTunnel.stop();
});

// ---------- who is asking ----------

/** The password is checked on the network listener, and on the main one only for requests that came through a proxy. */
function accessOf(req: IncomingMessage, kind: Kind): Access {
	return accessFor({
		listener: kind,
		tokenSet: Boolean(TOKEN),
		managed: MANAGED,
		passwordSet: Boolean(config.network().passwordHash),
		forwarded: isForwarded(req),
		loopbackSocket: isLoopbackSocket(req.socket.remoteAddress),
	});
}

const allowedHosts = (): string[] => [...config.network().allowedHosts, ...(tunnel.host() ? [tunnel.host() as string] : [])];

/** Whether this request may talk to us at all (Host/Origin rules differ per listener). */
function requestAllowed(req: IncomingMessage, kind: Kind, access: Access): boolean {
	if (access.mode === "deny") return false;
	if (kind === "network" || access.mode === "password") return networkRequestAllowed(req, allowedHosts(), EXTRA_ORIGINS);
	return originAllowed(req, { tokenRequired: Boolean(TOKEN), extraOrigins: EXTRA_ORIGINS });
}

/**
 * A share guest's own Bambao runs at its own origin, so its socket arrives with a foreign Origin. The Origin rule guards
 * credentials a browser attaches by itself (cookies); a socket here signs in with its first frame instead, so a foreign
 * page could only get in with a share token it already holds. Such a socket is therefore let in for share tokens only.
 */
function shareOnlyAllowed(req: IncomingMessage, access: Access): boolean {
	// A server deployment is reached by whatever name its operator gave it, so there is no list to check the Host against.
	if (access.mode === "token") return MANAGED;
	return access.mode === "password" && hostAllowed(req.headers.host, allowedHosts());
}

/** A share token first (guests), then the machine owner's token or password. */
function checkCredential(access: Access, secret: string): CredentialResult {
	if (access.mode === "none") return { ok: true };
	// A share token is only honoured where a credential is asked for anyway (the password listener, the tunnel, a token server).
	if (isShareToken(secret)) {
		if (access.mode === "deny") return { ok: false };
		const identity = host.shares.identityFor(secret);
		return identity ? { ok: true, identity } : { ok: false };
	}
	if (access.mode === "token" && tokensEqual(secret, TOKEN)) return { ok: true };
	if (access.mode === "password" && verifySession(config.network().secret, secret)) return { ok: true };
	return { ok: false };
}

function validCredential(access: Access, secret: string): boolean {
	if (access.mode === "none") return true;
	if (access.mode === "token") return tokensEqual(secret, TOKEN);
	if (access.mode === "password") return verifySession(config.network().secret, secret);
	return false;
}

function httpAuthorized(req: IncomingMessage, kind: Kind): boolean {
	const access = accessOf(req, kind);
	if (access.mode === "none") return true;
	const header = req.headers.authorization;
	if (header?.startsWith("Bearer ") && validCredential(access, header.slice(7))) return true;
	const cookie = parseCookies(req.headers.cookie)[COOKIE];
	return cookie !== undefined && validCredential(access, cookie);
}

// ---------- login ----------

/** 5 free tries per address, then 2s, 4s, ... up to 15 minutes; plus a coarse global brake against distributed guessing. */
const byAddress = new LoginLimiter(5, 2000, 15 * 60 * 1000);
const global = new LoginLimiter(40, 1000, 5 * 60 * 1000);

function clientKey(req: IncomingMessage): string {
	return req.socket.remoteAddress ?? "unknown";
}

type LoginResult = { ok: true; token: string } | { ok: false; message: string; retryAfter?: number };

async function tryLogin(req: IncomingMessage, password: unknown): Promise<LoginResult> {
	const key = clientKey(req);
	const wait = Math.max(byAddress.wait(key), global.wait("*"));
	if (wait > 0) return { ok: false, message: encodeError(new AppError("loginTooMany", { wait })), retryAfter: wait };
	const stored = config.network().passwordHash;
	const secret = config.network().secret;
	if (!stored || !secret) return { ok: false, message: encodeError(new AppError("loginNoPassword")) };
	// Count the attempt before the slow hash so a burst of parallel guesses cannot all slip past the limiter.
	byAddress.fail(key);
	global.fail("*");
	const ok = typeof password === "string" && (await verifyPassword(password, stored));
	if (!ok) return { ok: false, message: encodeError(new AppError("loginWrongPassword")) };
	byAddress.reset(key);
	global.refund("*");
	return { ok: true, token: signSession(secret) };
}

// ---------- listeners ----------

async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<unknown> {
	let size = 0;
	const chunks: Buffer[] = [];
	for await (const chunk of req) {
		size += (chunk as Buffer).length;
		if (size > limit) throw new AppError("bodyTooLarge");
		chunks.push(chunk as Buffer);
	}
	return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
	res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
	res.end(JSON.stringify(body));
}

function cookieHeader(value: string, req: IncomingMessage, maxAgeS?: number): string {
	const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
	const age = maxAgeS === undefined ? "" : `; Max-Age=${maxAgeS}`;
	return `${COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Strict; Path=/${age}${secure}`;
}

// ---------- on-demand runtimes ----------

let appliedBins: string[] = [];
let appliedEnv: string[] = [];

/** Pi's bash tool copies process.env on every spawn, so changing it here reaches the next command without a restart. */
function applyRuntimeEnv(next: RuntimeEnv): void {
	const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
	if (!strs(next.bins) || typeof next.env !== "object" || next.env === null) throw new Error("invalid runtime env");
	const key = Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "PATH";
	const rest = (process.env[key] ?? "").split(delimiter).filter((p) => p && !appliedBins.includes(p));
	process.env[key] = [...next.bins, ...rest].join(delimiter);
	appliedBins = [...next.bins];
	for (const k of appliedEnv) delete process.env[k];
	appliedEnv = [];
	for (const [k, v] of Object.entries(next.env)) {
		if (typeof v !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || k.toLowerCase() === "path") continue;
		process.env[k] = v;
		appliedEnv.push(k);
	}
}

async function handleHttp(req: IncomingMessage, res: ServerResponse, kind: Kind): Promise<void> {
	const url = new URL(req.url ?? "/", "http://x");
	const access = accessOf(req, kind);
	if (!requestAllowed(req, kind, access)) return json(res, 403, { error: "forbidden" });
	const needsLogin = access.mode !== "none";

	if (url.pathname === "/api/health") return json(res, 200, { ok: true, protocol: PROTOCOL_VERSION, authRequired: needsLogin, login: access.mode === "password" ? "password" : access.mode === "token" ? "token" : undefined });

	// Exchanges a credential for an HttpOnly cookie so plugin panel iframes can load authenticated routes.
	if (url.pathname === "/api/login" && req.method === "POST") {
		const body = (await readJson(req).catch(() => ({}))) as { token?: unknown; password?: unknown };
		if (access.mode === "password" && typeof body.password === "string") {
			const result = await tryLogin(req, body.password);
			if (!result.ok) return json(res, result.retryAfter ? 429 : 401, { error: result.message, retryAfter: result.retryAfter });
			return json(res, 200, { ok: true, token: result.token }, { "set-cookie": cookieHeader(result.token, req, 30 * 24 * 3600) });
		}
		if (needsLogin && (typeof body.token !== "string" || !validCredential(access, body.token))) return json(res, 401, { error: "invalid token" });
		return json(res, 200, { ok: true }, needsLogin ? { "set-cookie": cookieHeader(String(body.token), req) } : {});
	}
	if (url.pathname === "/api/logout" && req.method === "POST") return json(res, 200, { ok: true }, { "set-cookie": cookieHeader("", req, 0) });

	// One-time link from `file.link`: the system browser (which has no login) streams the file with a save name.
	if (url.pathname.startsWith("/api/download/") && (req.method === "GET" || req.method === "HEAD")) {
		const file = host.takeDownload(decodeURIComponent(url.pathname.slice("/api/download/".length)));
		if (!file) return json(res, 404, { error: "not found" });
		// ?view=1 on an HTML file renders it in the browser instead of saving it. The sandbox CSP gives the page an opaque
		// origin, so its scripts cannot reach this server's cookie or API.
		const view = url.searchParams.get("view") === "1" && /\.html?$/i.test(file.name);
		res.writeHead(200, {
			"content-type": view ? "text/html; charset=utf-8" : "application/octet-stream",
			"content-length": file.size,
			...(view
				? { "content-security-policy": "sandbox allow-scripts allow-forms allow-popups allow-modals" }
				: { "content-disposition": `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(file.name)}` }),
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
		});
		if (req.method === "HEAD") return void res.end();
		const stream = createReadStream(file.path);
		stream.on("error", () => res.destroy());
		res.on("close", () => stream.destroy());
		stream.pipe(res);
		return;
	}

	// A web chat page (ChatGPT's MCP connector) cannot sign in with the password, so this path carries its own token.
	if (isWebMcpPath(req.url)) return webAccess.handle(req, res);
	if (isPeerMcpPath(req.url)) return peerAccess.handle(req, res);

	if (url.pathname === "/api/web-access") {
		if (!httpAuthorized(req, kind)) return json(res, 401, { error: "unauthorized" });
		if (req.method === "POST") {
			const body = (await readJson(req)) as Partial<WebAccessPatch>;
			try {
				return json(res, 200, await webAccessView(webAccessPatch(body)));
			} catch (err) {
				return json(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		}
		return json(res, 200, await webAccessView());
	}

	if (url.pathname.startsWith("/plugins/")) {
		// A panel page is loaded by a sandboxed iframe that may not carry the cookie; it brings a pass instead.
		const passed = req.method === "GET" && host.panelTicketValid(url.searchParams.get("pt"));
		// Platform callbacks (/plugins/<name>/hook/*) cannot carry our login; the plugin verifies each one itself.
		// The OAuth redirect comes back from another site, so the SameSite=Strict login cookie is not sent; the flow's one-time `state` and PKCE verifier protect it.
		const hook = /^\/plugins\/[^/]+\/hook\//.test(url.pathname) || (req.method === "GET" && url.pathname === "/plugins/connectors/oauth/callback");
		if (!passed && !hook && !httpAuthorized(req, kind)) return json(res, 401, { error: "unauthorized" });
		const route = host.runtime.plugins.routes.find((r) => r.method === req.method && r.path === url.pathname);
		if (!route) return json(res, 404, { error: "not found" });
		await route.handler(req, res);
		return;
	}

	if (await serveStatic(WEB_ROOT, req, res)) return;
	json(res, 404, { error: "not found" });
}

function makeServer(kind: Kind): Server {
	const server = createServer((req, res) => {
		handleHttp(req, res, kind).catch((err: unknown) => {
			console.error("[prometheus] HTTP 错误", err);
			if (!res.headersSent) json(res, 500, { error: "internal error" });
			else res.end();
		});
	});
	server.on("upgrade", (req, socket, head) => {
		const { pathname } = new URL(req.url ?? "/", "http://x");
		const access = accessOf(req, kind);
		const allowed = pathname === "/ws" && requestAllowed(req, kind, access);
		const shareOnly = pathname === "/ws" && !allowed && shareOnlyAllowed(req, access);
		if (!allowed && !shareOnly) {
			socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
			socket.destroy();
			return;
		}
		// Only a direct connection from this machine skips compression; a tunnel also arrives on loopback, but forwarded.
		const direct = isLoopbackSocket(req.socket.remoteAddress) && !isForwarded(req);
		(direct ? sockets.local : sockets.remote).handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req, kind, shareOnly));
	});
	return server;
}

/** Compression only for remote clients; see socket-servers.ts for why local ones never get it. */
const sockets = createSocketServers({ maxPayload: MAX_FRAME_BYTES });
/** Both servers hand their sockets to one connection handler, registered here. */
const wss = sockets.remote;

// ---------- network settings ----------

const main = makeServer("main");
let net: Server | undefined;
let netError: string | undefined;
let mainPort = PORT;

function networkStatus(canEdit: boolean): NetworkStatus {
	const n = config.network();
	return {
		managed: MANAGED,
		lan: n.lan,
		port: n.port || DEFAULT_LAN_PORT,
		allowedHosts: n.allowedHosts,
		passwordSet: Boolean(n.passwordHash),
		listening: Boolean(net?.listening),
		...(netError ? { error: netError } : {}),
		addresses: net?.listening ? lanAddresses() : [],
		localPort: mainPort,
		canEdit: canEdit && !MANAGED,
		tunnel: tunnel.status(),
	};
}

function stopNetwork(): Promise<void> {
	const current = net;
	net = undefined;
	if (!current) return Promise.resolve();
	for (const c of clients) if (c.kind === "network") c.ws.close(1001, "network access closed");
	return new Promise((done) => {
		current.close(() => done());
		current.closeAllConnections?.();
	});
}

function startNetwork(): Promise<void> {
	return new Promise((done) => {
		const n = config.network();
		const server = makeServer("network");
		netError = undefined;
		server.once("error", (err: NodeJS.ErrnoException) => {
			netError = err.code === "EADDRINUSE" ? encodeError(new AppError("portInUse", { port: n.port })) : err.code === "EACCES" ? encodeError(new AppError("portDenied", { port: n.port })) : err.message;
			net = undefined;
			done();
		});
		server.listen(n.port, "0.0.0.0", () => {
			net = server;
			console.log(`[prometheus] 局域网访问已开启 0.0.0.0:${n.port}`);
			done();
		});
	});
}

/** Brings the network listener in line with the saved settings; never listens without a password. */
async function applyNetwork(): Promise<void> {
	await stopNetwork();
	const n = config.network();
	if (MANAGED || !n.lan || !n.passwordHash) return;
	await startNetwork();
}

async function updateNetwork(patch: NetworkPatch): Promise<NetworkStatus> {
	if (MANAGED) throw new AppError("listenManaged");
	const cur = config.network();
	let { passwordHash, secret } = cur;
	if (patch.password !== undefined) {
		passwordHash = await hashPassword(checkPasswordRules(patch.password));
		secret = newSecret();
	}
	if (patch.revokeSessions) secret = newSecret();
	const lan = patch.lan ?? cur.lan;
	if (lan && !passwordHash) throw new AppError("lanNeedsPassword");
	if (patch.tunnel && !passwordHash) throw new AppError("tunnelNeedsPassword");
	let port = cur.port;
	if (patch.port !== undefined) {
		if (!Number.isInteger(patch.port) || patch.port < 1024 || patch.port > 65535) throw new AppError("portRange");
		if (patch.port === mainPort) throw new AppError("portOccupiedBySelf");
		port = patch.port;
	}
	const allowedHosts = patch.allowedHosts === undefined ? cur.allowedHosts : normalizeHosts(patch.allowedHosts);
	const tunnelOn = patch.tunnel ?? cur.tunnel;
	const tunnelMode = patch.tunnel === true ? (patch.tunnelMode ?? cur.tunnelMode) : cur.tunnelMode;
	await config.setNetwork({ lan, port, allowedHosts, passwordHash, secret: secret ?? newSecret(), tunnel: tunnelOn, tunnelMode });
	const rebind = patch.lan !== undefined || patch.port !== undefined || patch.password !== undefined || patch.revokeSessions;
	if (rebind) await applyNetwork();
	// Signed-in devices on the old password lose access at once; the settings page itself is local and stays.
	if (patch.password !== undefined || patch.revokeSessions) for (const c of clients) if (c.access.mode === "password") c.ws.close(4003, "unauthorized");
	// The tunnel forwards to the main listener, where proxied requests must sign in with the password.
	if (patch.tunnel === true) {
		tunnel.stop();
		tunnel = tunnelMode === "bambao" ? fixedTunnel : quickTunnel;
		tunnel.start(mainPort);
	} else if (patch.tunnel === false) {
		quickTunnel.stop();
		fixedTunnel.stop();
	}
	return networkStatus(true);
}

// ---------- shares ----------

/** Expiry has no event of its own, so connected guests are checked this often. */
const SHARE_SWEEP_MS = 15_000;

/** Applies an owner's change to connected guests at once: a grant that stopped working disconnects them, a narrowed one is re-filtered and announced. */
function applyShareChange(grant: ShareGrantView): void {
	for (const c of clients) {
		if (!isShareIdentity(c.identity) || c.identity.share.grantId !== grant.id) continue;
		if (!host.shares.grantOf(grant.id)) {
			c.ws.close(4003, "share revoked");
			continue;
		}
		for (const id of [...c.sessions]) if (!host.shares.maySee(grant.id, id)) c.sessions.delete(id);
		send(c, { type: "share.changed", grant });
	}
}

host.shares.store.onChange(applyShareChange);
setInterval(() => {
	for (const c of clients) if (isShareIdentity(c.identity) && !host.shares.grantOf(c.identity.share.grantId)) c.ws.close(4003, "share expired");
}, SHARE_SWEEP_MS).unref();

// ---------- websocket ----------

wss.on("connection", (ws: WebSocket, req: IncomingMessage, kind: Kind, shareOnly = false) => {
	const access = accessOf(req, kind);
	const client: Client = { id: randomUUID(), ws, authed: access.mode === "none", sessions: new Set(), access, kind, watches: new Set() };
	clients.add(client);
	const login = access.mode === "password" ? "password" : access.mode === "token" ? "token" : undefined;
	send(client, { type: "hello", protocol: PROTOCOL_VERSION, authRequired: access.mode !== "none", ...(login ? { login } : {}), local: access.local });
	const authTimer = client.authed ? undefined : setTimeout(() => ws.close(4001, "auth timeout"), AUTH_TIMEOUT_MS);

	const since = Date.now();
	let alive = true;
	ws.on("pong", () => {
		alive = true;
	});
	// A loopback socket cannot die silently (no Wi-Fi, NAT or proxy in between; the OS closes it when either process exits), so the
	// heartbeat can only misjudge it: a server or page stalled for tens of seconds would have its healthy connection cut.
	const heartbeat = access.local
		? undefined
		: setInterval(() => {
				if (!alive) return ws.terminate();
				alive = false;
				try {
					ws.ping();
				} catch {
					ws.terminate();
				}
			}, HEARTBEAT_MS);

	// Without a listener a socket error (bad frame, oversized message) is thrown as an uncaught exception and kills the server.
	ws.on("error", (err) => {
		console.error("[prometheus] WebSocket 错误", err.message);
		ws.terminate();
	});

	ws.on("close", (code) => {
		// A page that is closed or reloaded says goodbye (1001, 1005). A local link that breaks without one, or never signs in, is a
		// disconnect the user sees while this server is fine; nothing else would tell.
		if (access.local && !stopping && (code === 1006 || code === 4001)) console.warn(`[prometheus] 本机客户端连接异常断开：代码 ${code}，已连接 ${Math.round((Date.now() - since) / 1000)} 秒，${client.authed ? "已登录" : "未完成登录"}`);
		clearTimeout(authTimer);
		clearInterval(heartbeat);
		clients.delete(client);
		try {
			for (const key of client.watches) reportWatchers(key);
		} catch (err) {
			console.error("[prometheus] 更新订阅失败", err);
		}
	});

	ws.on("message", async (raw) => {
		try {
			await onMessage(raw);
		} catch (err) {
			console.error("[prometheus] 处理消息失败", err);
		}
	});

	async function onMessage(raw: import("ws").RawData): Promise<void> {
		let frame: ClientFrame;
		try {
			frame = JSON.parse(raw.toString()) as ClientFrame;
		} catch {
			return send(client, { type: "error", message: encodeError(new AppError("invalidJsonFrame")) });
		}

		if (!client.authed) {
			// A socket from a foreign origin may only present a share token (see shareOnlyAllowed).
			const token = frame.type === "auth" && typeof frame.token === "string" ? frame.token : undefined;
			const checked = token !== undefined && (!shareOnly || isShareToken(token)) ? checkCredential(access, token) : undefined;
			if (checked?.ok) {
				client.authed = true;
				if (checked.identity) client.identity = checked.identity;
				clearTimeout(authTimer);
				return send(client, { type: "auth_ok" });
			}
			if (frame.type === "login" && access.mode === "password" && !shareOnly) {
				const result = await tryLogin(req, frame.password);
				if (!result.ok) {
					send(client, { type: "login_failed", message: result.message, ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}) });
					// Leave the socket open for another try until the auth timer runs out; the limiter slows guessing.
					return;
				}
				client.authed = true;
				clearTimeout(authTimer);
				return send(client, { type: "auth_ok", token: result.token });
			}
			return ws.close(4003, "unauthorized");
		}

		switch (frame.type) {
			case "auth":
			case "login":
				return send(client, { type: "auth_ok" });
			case "ping":
				return send(client, { type: "pong" });
			case "subscribe":
				if (isShareIdentity(client.identity) && !host.shares.maySee(client.identity.share.grantId, frame.sessionId)) return;
				client.sessions.add(frame.sessionId);
				return;
			case "unsubscribe":
				client.sessions.delete(frame.sessionId);
				return;
			case "plugin.watch":
			case "plugin.unwatch": {
				if (typeof frame.plugin !== "string" || typeof frame.topic !== "string" || frame.plugin.length > 64 || frame.topic.length > 64) return;
				if (isShareIdentity(client.identity)) return;
				const key = watchKey(frame.plugin, frame.topic);
				if (frame.type === "plugin.watch") {
					if (client.watches.has(key) || client.watches.size >= MAX_WATCHES) return;
					client.watches.add(key);
				} else if (!client.watches.delete(key)) return;
				reportWatchers(key);
				return;
			}
			case "rpc": {
				try {
					let data: unknown;
					if (isShareIdentity(client.identity) && (frame.method === "network.get" || frame.method === "network.set" || frame.method === "runtime.env" || frame.method.startsWith("webAccess.") || frame.method.startsWith("server.update."))) throw new AppError("shareForbidden", { method: frame.method });
					// The owner manages sharing from wherever they signed in; a guest cannot pass on what was shared with them.
					if (frame.method.startsWith("share.") && frame.method !== "share.whoami" && client.identity) throw new AppError("shareForbidden", { method: frame.method });
					if (frame.method === "network.get") data = networkStatus(access.local && !client.identity);
					else if (frame.method === "network.set") {
						// Only the machine itself, with nothing in between, may open or reshape network access.
						if (!access.local || client.identity) throw new AppError("networkLocalOnly");
						data = await updateNetwork(frame.params as NetworkPatch);
					} else if (frame.method === "webAccess.get" || frame.method === "webAccess.set") {
						// The address carries the credential for this machine's tools, so only the machine itself may read or change it.
						if (!access.local || client.identity) throw new AppError("networkLocalOnly");
						data = frame.method === "webAccess.get" ? await webAccessView() : await webAccessView(webAccessPatch(frame.params as Partial<WebAccessPatch>));
					} else if (frame.method === "server.update.get") data = shellUpdate.get();
					else if (frame.method === "server.update.check") data = shellUpdate.check(Boolean((frame.params as { preview?: boolean } | undefined)?.preview));
					else if (frame.method === "server.update.install") data = shellUpdate.install();
					else if (frame.method === "runtime.env") {
						// Changes what every command the agent runs inherits, so only the machine itself may do it.
						if (!access.local || client.identity) throw new AppError("networkLocalOnly");
						applyRuntimeEnv(frame.params as RuntimeEnv);
						data = null;
					} else {
						data = await host.call(frame.method, frame.params as never, client.identity ? { identity: client.identity } : undefined);
						if (frame.method === "session.create" || frame.method === "session.open") client.sessions.add((data as { id: string }).id);
						if (frame.method === "session.open" && (frame.params as { patches?: true }).patches) client.patches = true;
					}
					send(client, { type: "response", id: frame.id, ok: true, data });
				} catch (err) {
					send(client, { type: "response", id: frame.id, ok: false, error: encodeError(err) });
				}
				return;
			}
			default:
				send(client, { type: "error", message: encodeError(new AppError("unknownFrameType")) });
		}
	}
});

watchStalls();
const shellUpdate = new ShellUpdate();
shellUpdate.attach();

// The desktop shell saw the previous server die on its own (out of memory, killed by another program) and says how: that server could
// not write it down itself.
const lastExit = process.env.BAMBAO_LAST_EXIT;
delete process.env.BAMBAO_LAST_EXIT;
if (lastExit) console.error(`[prometheus] 本地服务端意外退出，已重新启动。退出状态：${lastExit}`);

// A stray error from a plugin or an agent must not take the whole server (and every connection) down.
process.on("uncaughtException", (err) => console.error("[prometheus] uncaughtException", err));
process.on("unhandledRejection", (err) => console.error("[prometheus] unhandledRejection", err));

// A previous instance may still be releasing the port (restart, update, crash). Retry for a while, then exit
// loudly so the supervisor restarts us; staying alive without a listener leaves every client disconnected.
const LISTEN_RETRY_MS = 1000;
const LISTEN_RETRY_MAX = 30;
let listenAttempts = 0;
const PREFERRED_RETRY_MS = 300;
const PREFERRED_RETRY_MAX = 10;
let listenPort = PREFERRED_PORT || PORT;
main.on("error", (err: NodeJS.ErrnoException) => {
	if (listenPort !== PORT) {
		// The app stops its old server before starting this one, so whoever still holds the port is another program: leave it alone.
		if (err.code === "EADDRINUSE" && listenAttempts < PREFERRED_RETRY_MAX) {
			listenAttempts++;
			setTimeout(() => main.listen(listenPort, HOST), PREFERRED_RETRY_MS);
			return;
		}
		console.warn(`[prometheus] 原端口 ${listenPort} 不可用（${err.code}），改用新端口`);
		listenPort = PORT;
		listenAttempts = 0;
		main.listen(PORT, HOST);
		return;
	}
	if (err.code === "EADDRINUSE" && listenAttempts < LISTEN_RETRY_MAX) {
		listenAttempts++;
		console.error(`[prometheus] 端口 ${PORT} 被占用，${LISTEN_RETRY_MS}ms 后重试 (${listenAttempts}/${LISTEN_RETRY_MAX})`);
		setTimeout(() => main.listen(PORT, HOST), LISTEN_RETRY_MS);
		return;
	}
	console.error("[prometheus] 无法监听主端口，退出", err);
	process.exit(1);
});

listenReachable(main, listenPort, HOST, (port) => {
	mainPort = port;
	const url = `http://${HOST.includes(":") ? `[${HOST}]` : HOST}:${mainPort}`;
	console.log(`[prometheus] 已启动 ${url}  (鉴权: ${TOKEN ? "令牌" : "仅本机"})`);
	// Machine-readable line for the desktop shell to detect readiness.
	console.log(`[bambao] 启动耗时 ${Math.round(process.uptime() * 1000)}ms (进程启动到监听端口)`);
		console.log(`BAMBAO_READY ${mainPort}`);
	void applyNetwork();
	// The public tunnel switch is remembered: reopen the tunnel that was on when the app last ran.
	const saved = config.network();
	if (!MANAGED && saved.tunnel && saved.passwordHash) {
		tunnel = saved.tunnelMode === "bambao" ? fixedTunnel : quickTunnel;
		tunnel.start(mainPort);
	}
});

async function shutdown(): Promise<void> {
	if (stopping) return;
	stopping = true;
	// Every client is cut off from here on. A cleanup that hangs would keep the process alive but unreachable, and the desktop app only
	// restarts a server that is gone.
	setTimeout(() => process.exit(0), SHUTDOWN_LIMIT_MS).unref();
	for (const c of clients) c.ws.close(1001, "server shutdown");
	main.close();
	tunnel.stop();
	webAccess.dispose();
	peerAccess.dispose();
	await stopNetwork();
	await host.dispose().catch(() => {});
	process.exit(0);
}
// The desktop app never stops its server with Ctrl+C, but any tool an agent runs shares the server's hidden console on Windows, and a
// Ctrl+C it sends there reaches this process too.
if (process.env.BAMBAO_PARENT_WATCH === "1") process.on("SIGINT", () => console.warn("[prometheus] 收到 Ctrl+C（来自服务端运行的某个工具），已忽略"));
else process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
// Desktop shell holds our stdin; when it exits (even if killed) the pipe closes and we follow.
if (process.env.BAMBAO_PARENT_WATCH === "1") {
	process.stdin.on("end", shutdown);
	process.stdin.on("error", shutdown);
	process.stdin.resume();
}
