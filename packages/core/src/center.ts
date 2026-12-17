import { AppError, BAMBAO_GATEWAY_ID, type CenterAnnouncement, type CenterInvite, type CenterNotice, type CenterLoginStart, type CenterStatus, type CenterVersionInfo, type GatewayConfig, type GatewayFormat, GATEWAY_FORMATS, type GatewayModel } from "@bambao/protocol";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createHmac, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import type { ConfigStore } from "./config.ts";
import { SigningProxy, type Ticket } from "./center-proxy.ts";
import { generateDeviceKey, isUsableDeviceKey, sessionIdFromJwt, signHandshake, type DeviceKey } from "./center-device-key.ts";

/**
 * Legacy proof for sessions that have no device key (signed in before device keys existed). Baked into the build
 * (BAMBAO_HANDSHAKE_SECRET at bundle time or in the environment); empty when the server does not ask for proof.
 * Sessions with a device key sign the handshake with it instead and need no secret.
 */
const HANDSHAKE_SECRET = process.env.BAMBAO_HANDSHAKE_SECRET ?? "";
const HANDSHAKE_BACKOFF_MS = 5 * 60_000;

export const DEFAULT_CENTER_URL = "https://bambao.us.goldras.edu.kg";

/** Secrets of the signed-in account. Only ever written owner-only. */
interface CenterState {
	deviceId: string;
	/** Identity registered with the account at sign-in; signs the gateway handshake. */
	deviceKey?: DeviceKey;
	refreshToken?: string;
	accessToken?: string;
	/** Epoch ms. */
	accessExp?: number;
	gatewayKey?: string;
	tunnelToken?: string;
	user?: { id: string; nickname?: string };
	/** Last /gateway/config, so the models stay visible when signed out or offline. */
	cachedConfig?: Json;
	/** Last /promo, for model prices. */
	cachedPromo?: Json;
}

class CenterHttpError extends Error {
	readonly status: number;
	readonly code: string;
	readonly data: unknown;
	constructor(status: number, code: string, data: unknown) {
		super(`${status} ${code}`);
		this.status = status;
		this.code = code;
		this.data = data;
	}
}

export interface CenterOptions {
	dataDir: string;
	config: ConfigStore;
	version: string;
	/** Called after the default gateway was added, updated or removed, so models and clients refresh. */
	gatewayChanged: () => void;
	/** Called after a sign-in completed or the login was dropped (sign-out, rejected refresh), so the device link follows. */
	authChanged?: () => void;
	baseUrl?: string;
	fetchImpl?: typeof fetch;
}

type Json = Record<string, unknown>;

const GUEST_KEY = "bambao-login-required";
const asObj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Maps a Center error code to the localisable app error. */
function toAppError(err: unknown): unknown {
	if (!(err instanceof CenterHttpError)) return err;
	switch (err.code) {
		case "insufficient_points":
			return new AppError("centerInsufficientPoints");
		case "already_checked_in":
			return new AppError("centerAlreadyCheckedIn");
		case "invalid_code":
			return new AppError("centerInvalidCode");
		case "code_used":
			return new AppError("centerCodeUsed");
		case "account_banned":
			return new AppError("centerBanned");
		case "rate_limited":
			return new AppError("centerRateLimited");
		case "gateway_unavailable":
			return new AppError("centerUnavailable");
		case "unauthorized":
		case "invalid_grant":
			return new AppError("centerLoginExpired");
		default:
			return new AppError("centerError", { code: err.code });
	}
}

/**
 * Client of BamBao.Center (docs/integration.md in that project). Everything here is optional:
 * without a login, or when the server is down, Bambao works as before.
 */
export class CenterService {
	readonly baseUrl: string;
	private readonly file: string;
	private state: CenterState | undefined;
	private pending: { deviceCode: string; expiresAt: number; key: DeviceKey } | undefined;
	private refreshing: Promise<void> | undefined;
	private writing: Promise<void> = Promise.resolve();
	private readonly doFetch: typeof fetch;

	private readonly opts: CenterOptions;
	private ticketCache: Ticket | undefined;
	private handshaking: Promise<Ticket | undefined> | undefined;
	private handshakeFailedAt = 0;
	private proxy: SigningProxy | undefined;

	constructor(opts: CenterOptions) {
		this.opts = opts;
		this.baseUrl = (opts.baseUrl || process.env.BAMBAO_CENTER_URL || DEFAULT_CENTER_URL).replace(/\/+$/, "");
		this.file = join(opts.dataDir, "center.json");
		this.doFetch = opts.fetchImpl ?? fetch;
	}

	// ---------- storage ----------

	private async load(): Promise<CenterState> {
		if (this.state) return this.state;
		try {
			const raw = JSON.parse(await readFile(this.file, "utf8")) as Partial<CenterState>;
			this.state = { ...raw, deviceId: str(raw.deviceId) ?? randomBytes(16).toString("hex") };
		} catch {
			this.state = { deviceId: randomBytes(16).toString("hex") };
		}
		return this.state;
	}

	private save(): Promise<void> {
		const run = async () => {
			const tmp = `${this.file}.tmp`;
			await mkdir(dirname(this.file), { recursive: true });
			await writeFile(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
			await rename(tmp, this.file);
			await chmod(this.file, 0o600).catch(() => {});
		};
		this.writing = this.writing.then(run, run);
		return this.writing;
	}

	// ---------- http ----------

	private async http(method: string, path: string, opts: { body?: unknown; token?: string; query?: Record<string, string> } = {}): Promise<unknown> {
		const url = new URL(`${this.baseUrl}${path}`);
		for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
		let res: Response;
		try {
			res = await this.doFetch(url, {
				method,
				headers: { accept: "application/json", ...(opts.body !== undefined ? { "content-type": "application/json" } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
				...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
				signal: AbortSignal.timeout(15_000),
			});
		} catch {
			throw new AppError("centerUnreachable");
		}
		const text = await res.text();
		let json: unknown;
		try {
			json = text ? JSON.parse(text) : {};
		} catch {
			json = {};
		}
		if (!res.ok) {
			const e = asObj(json);
			// A proxy error page is not a Center answer.
			if (!str(e.code) && res.status >= 500) throw new AppError("centerUnreachable");
			throw new CenterHttpError(res.status, str(e.code) ?? `http_${res.status}`, e.data);
		}
		return json;
	}

	/** A valid access token, refreshing it first when it is about to expire. Undefined when signed out. */
	private async accessToken(): Promise<string | undefined> {
		const s = await this.load();
		if (!s.refreshToken) return undefined;
		if (s.accessToken && (s.accessExp ?? 0) - Date.now() > 60_000) return s.accessToken;
		this.refreshing ??= this.refresh().finally(() => {
			this.refreshing = undefined;
		});
		await this.refreshing;
		return this.state?.accessToken;
	}

	private async refresh(): Promise<void> {
		const s = await this.load();
		for (let attempt = 0; ; attempt++) {
			try {
				const r = asObj(await this.http("POST", "/api/v1/auth/token", { body: { grantType: "refresh_token", refreshToken: s.refreshToken } }));
				this.applyTokens(s, r);
				await this.save();
				return;
			} catch (err) {
				// The answer may have been lost after the Center rotated the token; the Center accepts the old one again for a
				// minute and hands out a new one, so a single retry saves the login.
				if (attempt === 0 && err instanceof AppError && err.code === "centerUnreachable") {
					await new Promise((r) => setTimeout(r, 1500));
					continue;
				}
				// Only a definite rejection of the refresh token signs the user out; a network failure or a stray 401 from a proxy keeps the login for later.
				if (err instanceof CenterHttpError && (err.code === "invalid_grant" || err.code === "expired_token")) await this.clearLogin();
				throw toAppError(err);
			}
		}
	}

	private applyTokens(s: CenterState, r: Json): void {
		s.accessToken = str(r.accessToken);
		s.accessExp = Date.now() + (num(r.expiresIn) ?? 900) * 1000;
		if (str(r.refreshToken)) s.refreshToken = str(r.refreshToken);
		if (str(r.gatewayKey)) s.gatewayKey = str(r.gatewayKey);
		if (str(r.tunnelToken)) s.tunnelToken = str(r.tunnelToken);
		const u = asObj(r.user);
		if (str(u.id)) s.user = { id: str(u.id) as string, ...(str(u.nickname) ? { nickname: str(u.nickname) } : {}) };
	}

	/** Authenticated call; one retry after a refresh when the token was rejected early. */
	private async authed(method: string, path: string, body?: unknown, raw = false): Promise<unknown> {
		// `raw`: a refusal from Center is handed on as it is (for callers that word it themselves) instead of being turned into an app error.
		const fail = (e: unknown): unknown => (raw && e instanceof CenterHttpError && e.code !== "unauthorized" ? e : toAppError(e));
		const attempt = async (token: string) => this.http(method, path, { token, ...(body !== undefined ? { body } : {}) });
		let token = await this.accessToken();
		if (!token) throw new AppError("centerNotLoggedIn");
		try {
			return await attempt(token);
		} catch (err) {
			if (!(err instanceof CenterHttpError) || err.code !== "unauthorized") throw fail(err);
			const s = await this.load();
			s.accessExp = 0;
			token = await this.accessToken();
			if (!token) throw new AppError("centerLoginExpired");
			try {
				return await attempt(token);
			} catch (err2) {
				if (err2 instanceof CenterHttpError && err2.code === "unauthorized") await this.clearLogin();
				throw fail(err2);
			}
		}
	}

	private async clearLogin(): Promise<void> {
		this.ticketCache = undefined;
		const s = await this.load();
		delete s.refreshToken;
		delete s.accessToken;
		delete s.accessExp;
		delete s.gatewayKey;
		delete s.tunnelToken;
		delete s.user;
		await this.save();
		this.opts.authChanged?.();
		await this.syncGateway().catch(() => {});
	}

	// ---------- login ----------

	async loginStart(): Promise<CenterLoginStart> {
		const s = await this.load();
		let r: Json;
		// A fresh key per sign-in, kept in memory until the login completes so a half-finished sign-in cannot break a working session.
		const key = generateDeviceKey();
		try {
			r = asObj(await this.http("POST", "/api/v1/auth/device", { body: { clientName: "Bambao", platform: process.platform, deviceId: s.deviceId, appVersion: this.opts.version, devicePublicKey: key.publicKey } }));
		} catch (err) {
			throw toAppError(err);
		}
		const deviceCode = str(r.deviceCode);
		const verifyUrl = str(r.verifyUrl);
		if (!deviceCode || !verifyUrl) throw new AppError("centerError", { code: "bad_response" });
		const expiresIn = num(r.expiresIn) ?? 600;
		this.pending = { deviceCode, expiresAt: Date.now() + expiresIn * 1000, key };
		return { userCode: str(r.userCode) ?? "", verifyUrl, interval: Math.max(1, num(r.interval) ?? 5), expiresIn };
	}

	async loginPoll(): Promise<{ state: "pending" | "done" | "expired" | "denied" }> {
		const p = this.pending;
		if (!p) return { state: "expired" };
		if (Date.now() > p.expiresAt) {
			this.pending = undefined;
			return { state: "expired" };
		}
		let r: Json;
		try {
			r = asObj(await this.http("POST", "/api/v1/auth/token", { body: { grantType: "device_code", deviceCode: p.deviceCode } }));
		} catch (err) {
			if (err instanceof CenterHttpError) {
				if (err.code === "authorization_pending" || err.status === 428) return { state: "pending" };
				if (err.code === "expired_token") {
					this.pending = undefined;
					return { state: "expired" };
				}
				if (err.code === "access_denied") {
					this.pending = undefined;
					return { state: "denied" };
				}
			}
			// A flaky network while waiting is not a failure of the login itself.
			if (err instanceof AppError && err.code === "centerUnreachable") return { state: "pending" };
			throw toAppError(err);
		}
		this.pending = undefined;
		const s = await this.load();
		this.applyTokens(s, r);
		s.deviceKey = p.key;
		this.ticketCache = undefined;
		this.handshakeFailedAt = 0;
		await this.save();
		this.opts.authChanged?.();
		// The login stands even if the gateway cannot be set up right now; status() retries.
		await this.syncGateway().catch(() => {});
		return { state: "done" };
	}

	async logout(): Promise<void> {
		const token = await this.accessToken().catch(() => undefined);
		if (token) await this.http("POST", "/api/v1/auth/logout", { token }).catch(() => {});
		this.pending = undefined;
		await this.clearLogin();
	}

	// ---------- account ----------

	async status(refresh = false): Promise<CenterStatus> {
		const s = await this.load();
		const out: CenterStatus = {
			baseUrl: this.baseUrl,
			portalUrl: `${this.baseUrl}/app`,
			loggedIn: Boolean(s.refreshToken),
			gatewayReady: this.opts.config.gateways().some((g) => g.id === BAMBAO_GATEWAY_ID),
			gatewayHidden: this.opts.config.get().centerGatewayHidden,
			announcements: [],
			...(s.user ? { user: s.user } : {}),
		};
		const [ann, ver] = await Promise.all([this.announcements(), this.versionInfo()]);
		out.announcements = ann ?? [];
		if (ver) out.version = ver;
		if (!s.refreshToken) {
			if (!out.gatewayReady && !out.gatewayHidden) {
				await this.syncGateway().catch(() => {});
				out.gatewayReady = this.opts.config.gateways().some((g) => g.id === BAMBAO_GATEWAY_ID);
			}
			out.offline = ann === undefined && ver === undefined;
			return out;
		}
		try {
			const me = asObj(await this.authed("GET", "/api/v1/me"));
			const u = asObj(me.user);
			if (str(u.id)) {
				s.user = { id: str(u.id) as string, ...(str(u.nickname) ? { nickname: str(u.nickname) } : {}) };
				out.user = s.user;
			}
			out.points = num(asObj(me.points).balance);
			out.checkin = me.checkin === null ? null : this.parseCheckin(me.checkin);
			// Heal a missing gateway (first sync failed, or the config was wiped), and pick up model-list changes.
			if ((!out.gatewayReady && !out.gatewayHidden) || refresh) {
				await this.syncGateway().catch(() => {});
				out.gatewayReady = this.opts.config.gateways().some((g) => g.id === BAMBAO_GATEWAY_ID);
			}
		} catch (err) {
			if (err instanceof AppError && err.code === "centerUnreachable") out.offline = true;
			else if (err instanceof AppError && (err.code === "centerLoginExpired" || err.code === "centerNotLoggedIn")) {
				out.loggedIn = false;
				delete out.user;
			} else if (err instanceof AppError && err.code === "centerBanned") throw err;
			else out.offline = true;
		}
		return out;
	}

	private parseCheckin(raw: unknown): { today: boolean; streak: number; nextReward: number } | null {
		const c = asObj(raw);
		if (!raw || typeof raw !== "object") return null;
		return { today: c.today === true, streak: num(c.streak) ?? 0, nextReward: num(c.nextReward) ?? 0 };
	}

	async checkin(): Promise<{ reward: number; streak: number; balance: number }> {
		const r = asObj(await this.authed("POST", "/api/v1/checkin"));
		return { reward: num(r.reward) ?? 0, streak: num(r.streak) ?? 0, balance: num(r.balance) ?? 0 };
	}

	async redeem(code: string): Promise<{ points: number; balance: number }> {
		const r = asObj(await this.authed("POST", "/api/v1/redeem", { code: code.trim() }));
		return { points: num(r.points) ?? 0, balance: num(r.balance) ?? 0 };
	}

	async invite(): Promise<CenterInvite> {
		const r = asObj(await this.authed("GET", "/api/v1/invite"));
		const rules = asObj(r.rules);
		const code = str(r.code) ?? "";
		const recent = (Array.isArray(r.recent) ? r.recent : []).flatMap((raw): CenterInvite["recent"] => {
			const e = asObj(raw);
			return [{ who: str(e.who) ?? "", points: num(e.points) ?? 0, at: str(e.at) ?? "" }];
		});
		return {
			enabled: r.enabled === true,
			inviterPoints: num(rules.inviterPoints) ?? 0,
			inviteePoints: num(rules.inviteePoints) ?? 0,
			maxPerUser: num(rules.maxPerUser) ?? 0,
			link: str(r.link) ?? (code ? `${this.baseUrl}/register?invite=${encodeURIComponent(code)}` : ""),
			code,
			invited: num(r.invited) ?? 0,
			earned: num(r.earned) ?? 0,
			recent,
		};
	}

	/**
	 * The bot market on Center. Browsing the list and one bot's page is public; sharing, adding, reporting and "mine" need sign-in.
	 * A refusal from Center (bad input, over a limit, not found) comes back as `{ error: { code, data } }` so the caller can word it;
	 * network and login problems throw as usual.
	 */
	async market(method: "GET" | "POST" | "DELETE", path: string, opts: { query?: Record<string, string>; body?: unknown } = {}): Promise<unknown> {
		// Plugin versions carry dots (1.2.0); ".." never belongs in a path.
		if (!/^\/api\/v1\/market\/[\w/.-]*$/.test(path) || path.includes("..")) throw new AppError("centerError", { code: "bad_path" });
		// Browsing and the update / revocation check need no sign-in, so a signed-out app still learns about revoked plugins.
		const open =
			(method === "GET" && /^\/api\/v1\/market\/(bots(\/[0-9a-f-]{36})?|plugins(\/[a-z0-9][\w.-]*(\/versions\/[\w.-]+\/bundle)?)?)$/i.test(path)) ||
			(method === "POST" && path === "/api/v1/market/plugins/check");
		try {
			return open ? await this.http(method, path, { ...(opts.query ? { query: opts.query } : {}), ...(opts.body !== undefined ? { body: opts.body } : {}) }) : await this.authed(method, path, opts.body, true);
		} catch (err) {
			if (err instanceof CenterHttpError && err.code !== "unauthorized") return { error: { code: err.code, ...(err.data ? { data: err.data } : {}) } };
			throw toAppError(err);
		}
	}

	/** The bell's feed. Announcements need no login; the personal inbox is added when signed in and quietly left out when it cannot be read. */
	async notices(): Promise<{ items: CenterNotice[]; unread: number }> {
		const level = (v: unknown): CenterNotice["level"] => (v === "success" || v === "warning" || v === "critical" ? v : "info");
		const parse = (raw: unknown, source: CenterNotice["source"]): CenterNotice[] => {
			const a = asObj(raw);
			const id = str(a.id);
			const title = str(a.title);
			if (!id || !title) return [];
			const body = str(a.body);
			const type = str(a.type);
			return [{ id, source, level: level(a.level), title, ...(body ? { body } : {}), ...(type ? { type } : {}), createdAt: str(a.createdAt) ?? new Date(0).toISOString(), ...(source === "personal" ? { read: a.read === true } : {}) }];
		};
		const list = (r: unknown): unknown[] => (Array.isArray(asObj(r).items) ? (asObj(r).items as unknown[]) : []);
		const [ann, mine] = await Promise.all([
			this.http("GET", "/api/v1/announcements", { query: { platform: process.platform } }).catch(() => undefined),
			(async () => ((await this.load()).refreshToken ? await this.authed("GET", "/api/v1/notifications", undefined) : undefined))().catch(() => undefined),
		]);
		const items = [...list(ann).flatMap((r) => parse(r, "announcement")), ...list(mine).flatMap((r) => parse(r, "personal"))];
		items.sort((x, y) => y.createdAt.localeCompare(x.createdAt));
		return { items, unread: num(asObj(mine).unread) ?? 0 };
	}

	async markNoticesRead(ids: string[] | undefined, all: boolean): Promise<{ unread: number }> {
		const r = asObj(await this.authed("POST", "/api/v1/notifications/read", all ? { all: true } : { ids: ids ?? [] }));
		return { unread: num(r.unread) ?? 0 };
	}

	async deleteNotices(ids: string[]): Promise<{ unread: number }> {
		// Deleted one by one; a message that is already gone is the outcome we wanted. The client re-reads the list afterwards.
		await Promise.allSettled(ids.map((id) => this.authed("DELETE", `/api/v1/notifications/${encodeURIComponent(id)}`)));
		const r = asObj(await this.authed("GET", "/api/v1/notifications", undefined));
		return { unread: num(r.unread) ?? 0 };
	}

	private async announcements(): Promise<CenterAnnouncement[] | undefined> {
		try {
			const r = asObj(await this.http("GET", "/api/v1/announcements", { query: { platform: process.platform } }));
			const items = Array.isArray(r.items) ? r.items : Array.isArray(r) ? (r as unknown[]) : [];
			return items.flatMap((raw): CenterAnnouncement[] => {
				const a = asObj(raw);
				const title = str(a.title);
				if (!title) return [];
				const body = str(a.body) ?? str(a.content);
				return [{ id: str(a.id) ?? title, title, ...(body ? { body } : {}) }];
			});
		} catch {
			return undefined;
		}
	}

	private async versionInfo(): Promise<CenterVersionInfo | undefined> {
		try {
			const r = asObj(await this.http("GET", "/api/v1/client/version", { query: { version: this.opts.version } }));
			return {
				...(str(r.latest) ? { latest: str(r.latest) } : {}),
				...(str(r.minimum) ? { minimum: str(r.minimum) } : {}),
				...(str(r.downloadUrl) ? { downloadUrl: str(r.downloadUrl) } : {}),
				updateAvailable: r.updateAvailable === true,
				mustUpdate: r.mustUpdate === true,
			};
		} catch {
			return undefined;
		}
	}

	// ---------- default gateway ----------

	/**
	 * Handshake ticket for signed gateway requests (docs §4.0). Undefined when signed out or when the server
	 * refused us: a refusal means the proof secret is wrong, so it is not retried for a few minutes.
	 */
	private async ticket(force: boolean): Promise<Ticket | undefined> {
		const s = await this.load();
		if (!s.refreshToken) return undefined;
		if (!force && this.ticketCache && Date.now() < this.ticketCache.renewAt) return this.ticketCache;
		if (force) {
			// The gateway refused what we hold (ticket forgotten after a Center restart, stale key...): renew the local credentials, not just the ticket.
			this.handshakeFailedAt = 0;
			s.accessExp = 0;
		}
		if (Date.now() - this.handshakeFailedAt < HANDSHAKE_BACKOFF_MS) return this.ticketCache;
		this.handshaking ??= this.handshake().finally(() => {
			this.handshaking = undefined;
		});
		return this.handshaking;
	}

	private async handshake(): Promise<Ticket | undefined> {
		const ts = Math.floor(Date.now() / 1000);
		const proof = HANDSHAKE_SECRET ? createHmac("sha256", HANDSHAKE_SECRET).update(String(ts)).digest("hex") : undefined;
		try {
			// A session with a registered device key proves itself with it. The Center ignores the signature for older
			// sessions that have none and falls back to `proof`, so both are sent when available.
			const key = (await this.load()).deviceKey;
			const sid = isUsableDeviceKey(key) ? sessionIdFromJwt((await this.accessToken()) ?? "") : undefined;
			const deviceSig = key && sid ? signHandshake(key, sid, ts) : undefined;
			const r = asObj(await this.authed("POST", "/api/v1/gateway/handshake", { ts, ...(proof ? { proof } : {}), ...(deviceSig ? { deviceSig } : {}) }));
			const ticket = str(r.ticket);
			const signKey = str(r.signKey);
			if (!ticket || !signKey) throw new AppError("centerError", { code: "bad_handshake" });
			// Tickets live an hour; renew ten minutes early.
			this.ticketCache = { ticket, signKey, renewAt: Date.now() + Math.max(60, (num(r.expiresIn) ?? 3600) - 600) * 1000 };
			this.handshakeFailedAt = 0;
			return this.ticketCache;
		} catch (err) {
			// A flaky network is retried on the next request; a definite refusal backs off.
			if (!(err instanceof AppError && err.code === "centerUnreachable")) this.handshakeFailedAt = Date.now();
			return undefined;
		}
	}

	/** Loopback URL the gateway is registered under, so every request is signed on its way out. */
	private async signedBaseUrl(remote: string): Promise<string> {
		this.proxy ??= new SigningProxy({ origin: new URL(remote).origin, ticket: (force) => this.ticket(force) });
		const local = await this.proxy.start();
		return `${local}${new URL(remote).pathname.replace(/\/+$/, "")}`;
	}

	dispose(): void {
		this.proxy?.stop();
	}

	/** What frpc needs for the account's fixed address; the token is the one saved at sign-in. */
	async tunnelConfig(): Promise<{ serverAddr: string; serverPort: number; subdomain: string; host: string; token: string }> {
		const r = asObj(await this.authed("GET", "/api/v1/tunnel/config"));
		const token = (await this.load()).tunnelToken;
		if (!token) throw new AppError("centerNoTunnelToken");
		const serverAddr = str(r.serverAddr);
		const subdomain = str(r.subdomain);
		const host = str(r.host);
		if (!serverAddr || !subdomain || !host) throw new AppError("centerUnreachable");
		return { serverAddr, serverPort: num(r.serverPort) ?? 7000, subdomain, host, token };
	}

	/**
	 * What the device link (/api/v1/devices/link) needs: its WebSocket URL, a fresh access token, this device's session id
	 * and key. Undefined when signed out or when this login has no usable device key; a network failure while refreshing
	 * the token throws, so the caller retries later.
	 */
	async linkCredentials(): Promise<{ url: string; token: string; sid: string; key: DeviceKey } | undefined> {
		const s = await this.load();
		if (!s.refreshToken || !isUsableDeviceKey(s.deviceKey)) return undefined;
		const key = s.deviceKey;
		const token = await this.accessToken();
		const sid = token ? sessionIdFromJwt(token) : undefined;
		if (!token || !sid) return undefined;
		const base = new URL(this.baseUrl);
		const url = `${base.protocol === "https:" ? "wss:" : "ws:"}//${base.host}${base.pathname.replace(/\/+$/, "")}/api/v1/devices/link`;
		return { url, token, sid, key };
	}

	async signedIn(): Promise<boolean> {
		return Boolean((await this.load()).refreshToken);
	}

	async setGatewayHidden(hidden: boolean): Promise<void> {
		await this.opts.config.setCenterGatewayHidden(hidden);
		if (hidden) await this.removeGateway();
		else await this.syncGateway();
	}

	/**
	 * Registers (or refreshes) the read-only `bambao` gateway. It is there for everyone, signed in or not, unless the
	 * user hid it: signed out it carries a placeholder key, so picking it fails until they sign in.
	 */
	async syncGateway(): Promise<void> {
		if (this.opts.config.get().centerGatewayHidden) return this.removeGateway();
		const s = await this.load();
		let r: Json | undefined;
		try {
			r = asObj(s.refreshToken ? await this.authed("GET", "/api/v1/gateway/config") : await this.http("GET", "/api/v1/gateway/config"));
			if (!Array.isArray(r.models)) r = undefined;
		} catch {
			r = undefined;
		}
		if (r) {
			s.cachedConfig = r;
			await this.save();
		} else r = s.cachedConfig;
		if (!r) return;
		// Model prices (points per 1k tokens) come from the public promo page; cost is USD per 1M tokens.
		let promo: Json | undefined;
		try {
			promo = asObj(await this.http("GET", "/api/v1/promo"));
			if (!Array.isArray(promo.models)) promo = undefined;
		} catch {
			promo = undefined;
		}
		if (promo) {
			s.cachedPromo = promo;
			await this.save();
		} else promo = s.cachedPromo;
		const perUsd = num(promo?.pointsPerUsd) ?? 0;
		const prices = new Map<string, { input: number; output: number }>();
		if (perUsd > 0) {
			for (const raw of Array.isArray(promo?.models) ? (promo?.models as unknown[]) : []) {
				const m = asObj(raw);
				const id = str(m.id);
				const i = num(m.in1k);
				const o = num(m.out1k);
				if (id && i !== undefined && o !== undefined) prices.set(id, { input: (i / perUsd) * 1000, output: (o / perUsd) * 1000 });
			}
		}
		if (s.refreshToken && !s.gatewayKey) {
			// The key is only shown at login; this device lost it, so mint a new one.
			const k = asObj(await this.authed("POST", "/api/v1/gateway/key/rotate"));
			const key = str(k.gatewayKey) ?? str(k.key);
			if (!key) throw new AppError("centerError", { code: "no_gateway_key" });
			s.gatewayKey = key;
			await this.save();
		}
		const format = (GATEWAY_FORMATS as readonly string[]).includes(String(r.format)) ? (r.format as GatewayFormat) : "openai-completions";
		const modelFormats = (v: unknown): GatewayFormat[] => (Array.isArray(v) ? v.filter((f): f is GatewayFormat => (GATEWAY_FORMATS as readonly string[]).includes(String(f))) : []);
		const models: GatewayModel[] = (Array.isArray(r.models) ? r.models : []).flatMap((raw): GatewayModel[] => {
			const m = asObj(raw);
			const id = str(m.id);
			if (!id) return [];
			return [
				{
					id,
					...(str(m.name) ? { name: str(m.name) } : {}),
					...(num(m.contextWindow) ? { contextWindow: num(m.contextWindow) } : {}),
					...(num(m.maxTokens) ? { maxTokens: num(m.maxTokens) } : {}),
					reasoning: m.reasoning === true,
					vision: m.vision === true,
					// The Center caps the thinking effort; PI only offers xhigh/max when the model opts in, so a cap below them adds nothing.
					...(m.reasoning === true && (m.maxThinking === "xhigh" || m.maxThinking === "max") ? { xhigh: true } : {}),
					...(m.reasoning === true && m.maxThinking === "max" ? { max: true } : {}),
					// Only sent when the Center knows the model is not open to every protocol.
					...(modelFormats(m.formats).length ? { formats: modelFormats(m.formats) } : {}),
					...(prices.has(id) ? { cost: { ...(prices.get(id) as { input: number; output: number }), cacheRead: 0, cacheWrite: 0 } } : {}),
				},
			];
		});
		let baseUrl = str(r.baseUrl) ?? `${this.baseUrl}/ai/api`;
		// `handshake` in the config means the server only takes signed requests from Bambao clients.
		const signed = Boolean(r.handshake && typeof r.handshake === "object");
		if (signed) {
			baseUrl = await this.signedBaseUrl(baseUrl);
			if (s.refreshToken) void this.ticket(false);
		}
		// Further protocols the same key serves (Claude Code speaks Anthropic Messages, Codex OpenAI Responses).
		const alternates: Partial<Record<GatewayFormat, string>> = {};
		for (const [fmt, url] of Object.entries(asObj(r.alternates))) {
			if (fmt === format || !(GATEWAY_FORMATS as readonly string[]).includes(fmt) || !str(url)) continue;
			alternates[fmt as GatewayFormat] = signed ? await this.signedBaseUrl(url as string) : (url as string);
		}
		if (!models.length) {
			// Nothing to offer yet; a gateway without models is invalid and would only confuse the picker.
			await this.removeGateway();
			return;
		}
		const gateway: GatewayConfig = {
			id: BAMBAO_GATEWAY_ID,
			name: str(r.name) ?? "Bambao",
			format,
			baseUrl,
			auth: { type: "native" },
			apiKey: s.refreshToken && s.gatewayKey ? s.gatewayKey : GUEST_KEY,
			models,
			...(Object.keys(alternates).length ? { alternates } : {}),
			enabled: true,
			readOnly: true,
		};
		const before = JSON.stringify(this.opts.config.gateways().find((g) => g.id === BAMBAO_GATEWAY_ID));
		const saved = await this.opts.config.saveGateway(gateway);
		if (before !== JSON.stringify(saved)) this.opts.gatewayChanged();
	}

	private async removeGateway(): Promise<void> {
		if (!this.opts.config.gateways().some((g) => g.id === BAMBAO_GATEWAY_ID)) return;
		await this.opts.config.deleteGateway(BAMBAO_GATEWAY_ID);
		this.opts.gatewayChanged();
	}
}
