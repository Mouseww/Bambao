import { type ClientFrame, decodeBinaryFrame, type RpcMethod, type RpcParams, type RpcResult, type ServerFrame } from "@bambao/protocol";
import { logConn, safeUrl } from "./connLog.ts";
import { defineMessages, tr } from "./i18n.ts";

const M = defineMessages({
	zh: {
		closedAbruptly: "连接已断开",
		closed: "连接已关闭",
		offline: "与服务端的连接已断开，操作未执行。正在自动重连，恢复后请重试",
	},
	en: {
		closedAbruptly: "The connection was lost",
		closed: "The connection is closed",
		offline: "Not connected to the server, so nothing was done. Reconnecting automatically; try again once it is back",
	},
});

/** The request never left: the socket is down (or did not come up in time). Callers show it once, not per click. */
export class OfflineError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "OfflineError";
	}
}

/** How long a request waits for a connection that is still being set up before it gives up. */
const READY_TIMEOUT_MS = 8_000;
/** How long an overdue ping's answer may still be sitting in the page's message queue before the socket is judged dead. */
const PONG_GRACE_MS = 1_000;

export interface BackendTarget {
	wsUrl: string;
	httpBase: string;
	token?: string;
	label: string;
}

export type ConnState = "idle" | "connecting" | "open" | "unauthorized" | "closed";

/** What the server asked for on connect: nothing, a password (network/proxied access) or the deployment token. */
export type LoginKind = "none" | "password" | "token";

interface Pending {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
}

/**
 * Lets another backend serve some conversations through this client: a workspace someone shared with us lives on their
 * machine, but the chat screens only know this client. Anything addressed to such a session goes to the owning client.
 */
export interface SessionRouter {
	clientFor(sessionId: string): BambaoClient | undefined;
}

/** The session a request is about, when its params name one. */
export function sessionOf(params: unknown): string | undefined {
	const id = params && typeof params === "object" ? (params as { sessionId?: unknown }).sessionId : undefined;
	return typeof id === "string" ? id : undefined;
}

/** WebSocket client with first-frame auth, request correlation and exponential-backoff reconnect. */
export class BambaoClient {
	readonly target: BackendTarget;
	state: ConnState = "idle";
	/** Set from the server's hello; settings that reshape network access are only offered when true. */
	local = false;
	loginKind: LoginKind = "none";
	/** Called with the session token after a password login, so it can be saved for next time. */
	onSession: ((token: string) => void) | undefined;
	/** Set on the main client only: sends requests and subscriptions for shared sessions to the backend that owns them. */
	router: SessionRouter | undefined;
	private ws: WebSocket | undefined;
	private seq = 0;
	private retry = 0;
	private stopped = false;
	private retryTimer: ReturnType<typeof setTimeout> | undefined;
	private watchdog: ReturnType<typeof setInterval> | undefined;
	private unbindWake: (() => void) | undefined;
	private lastSeen = 0;
	/** When the outstanding ping went out (0: none, or it was answered). A socket is only dead if a ping stays unanswered. */
	private pingSentAt = 0;
	private lastCheck = 0;
	private connectingSince = 0;
	private waiters: { resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }[] = [];
	private readonly pending = new Map<string, Pending>();
	private readonly subscriptions = new Set<string>();
	private readonly previews = new Set<string>();
	/** Plugin topics being watched, as `<plugin>\0<topic>` with a reference count. */
	private readonly watches = new Map<string, number>();
	private readonly frameListeners = new Set<(frame: ServerFrame) => void>();
	private readonly stateListeners = new Set<(state: ConnState) => void>();

	constructor(target: BackendTarget) {
		this.target = target;
	}

	connect(): void {
		this.stopped = false;
		clearTimeout(this.retryTimer);
		// Never leave an older socket behind: it would stay registered on the server as a second client.
		const old = this.ws;
		this.ws = undefined;
		if (old) {
			old.onclose = null;
			old.onmessage = null;
			try {
				old.close();
			} catch {}
		}
		this.setState("connecting");
		logConn(this.target.label, "connect", { url: safeUrl(this.target.wsUrl), attempt: this.retry, hadOld: !!old });
		this.connectingSince = Date.now();
		this.lastSeen = Date.now();
		this.pingSentAt = 0;
		this.lastCheck = Date.now();
		this.startWatchdog();
		let ws: WebSocket;
		try {
			ws = new WebSocket(this.target.wsUrl);
		} catch (e) {
			logConn(this.target.label, "ws-construct-failed", { error: e instanceof Error ? e.message : String(e) });
			this.scheduleRetry();
			return;
		}
		ws.binaryType = "arraybuffer";
		this.ws = ws;
		ws.onopen = () => logConn(this.target.label, "ws-open", { ms: Date.now() - this.connectingSince });
		ws.onerror = () => logConn(this.target.label, "ws-error", { state: this.state });
		ws.onmessage = (ev) => {
			this.lastSeen = Date.now();
			this.pingSentAt = 0;
			if (ev.data instanceof ArrayBuffer) {
				const decoded = decodeBinaryFrame(new Uint8Array(ev.data));
				if (decoded?.header.type === "plugin.event") this.handle({ ...(decoded.header as Extract<ServerFrame, { type: "plugin.event" }>), binary: decoded.payload });
				return;
			}
			let frame: ServerFrame;
			try {
				frame = JSON.parse(String(ev.data)) as ServerFrame;
			} catch {
				return;
			}
			this.handle(frame);
		};
		ws.onclose = (ev) => {
			if (this.ws !== ws) return;
			logConn(this.target.label, "ws-close", { code: ev.code, reason: ev.reason, clean: ev.wasClean, state: this.state, openMs: Date.now() - this.connectingSince });
			this.failPending(tr(M, "closedAbruptly"));
			// Closing the idle socket to ask for credentials must not replace the sign-in prompt with "closed".
			if (this.state === "unauthorized") return;
			// 4001 is only the server's sign-in timeout (slow link, busy server): try again instead of asking for credentials.
			if (ev.code === 4003) {
				this.stopped = true;
				this.setState("unauthorized");
				return;
			}
			this.setState("closed");
			this.scheduleRetry();
		};
	}

	private scheduleRetry(): void {
		if (this.stopped) return;
		clearTimeout(this.retryTimer);
		const delay = Math.min(500 * 2 ** this.retry++, 10_000) + Math.random() * 300;
		logConn(this.target.label, "retry-scheduled", { retry: this.retry, delayMs: Math.round(delay) });
		this.retryTimer = setTimeout(() => !this.stopped && this.connect(), delay);
	}

	/** Detects connections that died without a close (sleep, proxy timeout, dropped Wi-Fi) and forces a reconnect. */
	private startWatchdog(): void {
		if (this.watchdog) return;
		const check = () => {
			if (this.stopped || !this.ws) return;
			const now = Date.now();
			const gap = now - this.lastCheck;
			this.lastCheck = now;
			if (this.state === "connecting" && now - this.connectingSince > 12_000) return this.drop("connect-timeout");
			if (this.state !== "open") return;
			// This machine's own server over loopback cannot die without a close event, so a silent socket only means a busy page or server;
			// dropping it would turn a stall into a disconnect (and failed clicks). Only a real close counts here.
			if (this.local) return;
			// A hidden window, a tray-parked app or a sleeping laptop stretches this timer to a minute or more. Silence over such a gap says
			// nothing about the socket, so ask it once and judge only the answer (a dead one then fails the next check).
			if (gap > 30_000) return this.probe();
			// Judge only a ping that stayed unanswered; plain quiet time on an idle chat is normal.
			if (this.pingSentAt) {
				if (now - this.pingSentAt > 25_000) this.dropIfStillUnanswered(this.pingSentAt);
				return;
			}
			this.probe();
		};
		this.watchdog = setInterval(check, 15_000);
		if (typeof window !== "undefined") {
			const wake = () => {
				if (this.stopped) return;
				logConn(this.target.label, "wake", { state: this.state });
				if (this.state === "closed") {
					this.retry = 0;
					this.connect();
				} else if (this.state === "open") this.probe();
			};
			const onVisible = () => document.visibilityState === "visible" && wake();
			window.addEventListener("online", wake);
			document.addEventListener("visibilitychange", onVisible);
			this.unbindWake = () => {
				window.removeEventListener("online", wake);
				document.removeEventListener("visibilitychange", onVisible);
			};
		}
	}

	/** Sends a ping and starts timing its answer. */
	private probe(): void {
		this.pingSentAt = Date.now();
		this.send({ type: "ping" });
	}

	/**
	 * After a page freeze (heavy rendering) this timer can run before the pong that arrived meanwhile is delivered, which
	 * killed healthy connections. Give queued messages a moment to land, then drop only if that same ping is still unanswered.
	 */
	private dropIfStillUnanswered(ping: number): void {
		setTimeout(() => {
			if (!this.stopped && this.state === "open" && this.pingSentAt === ping) this.drop("ping-unanswered");
		}, PONG_GRACE_MS);
	}

	/** Gives up on the current socket and reconnects right away. */
	private drop(why: string): void {
		logConn(this.target.label, "drop", { why, state: this.state, silentMs: Date.now() - this.lastSeen });
		const ws = this.ws;
		this.ws = undefined;
		if (ws) {
			ws.onclose = null;
			ws.onmessage = null;
			try {
				ws.close();
			} catch {}
		}
		this.failPending(tr(M, "closedAbruptly"));
		this.setState("closed");
		this.scheduleRetry();
	}

	close(): void {
		this.stopped = true;
		clearTimeout(this.retryTimer);
		clearInterval(this.watchdog);
		this.watchdog = undefined;
		this.unbindWake?.();
		this.unbindWake = undefined;
		this.ws?.close();
		this.failPending(tr(M, "closed"));
	}

	/** The client that actually serves this session (another backend for a shared one). */
	clientFor(sessionId: string | undefined): BambaoClient {
		const other = sessionId === undefined ? undefined : this.router?.clientFor(sessionId);
		return other && other !== this ? other : this;
	}

	async rpc<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
		const owner = this.clientFor(sessionOf(params));
		if (owner !== this) return owner.rpc(method, params);
		await this.ready();
		const id = `r${++this.seq}`;
		return new Promise<RpcResult<M>>((resolve, reject) => {
			this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
			this.send({ type: "rpc", id, method, params } as ClientFrame);
		});
	}

	subscribe(sessionId: string): void {
		const owner = this.clientFor(sessionId);
		if (owner !== this) return owner.subscribe(sessionId);
		this.subscriptions.add(sessionId);
		if (this.previews.has(sessionId)) return;
		if (this.state === "open") this.send({ type: "subscribe", sessionId });
	}

	unsubscribe(sessionId: string): void {
		const owner = this.clientFor(sessionId);
		if (owner !== this) return owner.unsubscribe(sessionId);
		this.subscriptions.delete(sessionId);
		if (this.previews.has(sessionId)) return;
		if (this.state === "open") this.send({ type: "unsubscribe", sessionId });
	}

	/** The server also subscribes on session.open, which can finish after the tile unmounts. */
	releaseUnused(sessionId: string): void {
		const owner = this.clientFor(sessionId);
		if (owner !== this) return owner.releaseUnused(sessionId);
		if (!this.subscriptions.has(sessionId) && !this.previews.has(sessionId) && this.state === "open") this.send({ type: "unsubscribe", sessionId });
	}

	/** A visible panel tile can overlap the full conversation, including during navigation. */
	preview(sessionId: string): () => void {
		const owner = this.clientFor(sessionId);
		if (owner !== this) return owner.preview(sessionId);
		this.previews.add(sessionId);
		if (!this.subscriptions.has(sessionId) && this.state === "open") this.send({ type: "subscribe", sessionId });
		return () => {
			this.previews.delete(sessionId);
			if (!this.subscriptions.has(sessionId) && this.state === "open") this.send({ type: "unsubscribe", sessionId });
		};
	}

	/** Receive `plugin.event` frames for a plugin topic (through onFrame) until the returned function is called. */
	watch(plugin: string, topic: string): () => void {
		const key = `${plugin}\0${topic}`;
		const n = this.watches.get(key) ?? 0;
		this.watches.set(key, n + 1);
		if (n === 0 && this.state === "open") this.send({ type: "plugin.watch", plugin, topic });
		let done = false;
		return () => {
			if (done) return;
			done = true;
			const left = (this.watches.get(key) ?? 1) - 1;
			if (left > 0) return void this.watches.set(key, left);
			this.watches.delete(key);
			if (this.state === "open") this.send({ type: "plugin.unwatch", plugin, topic });
		};
	}

	/** Delivers a frame from another backend (a shared session's events) to this client's listeners as if it came from here. */
	relay(frame: ServerFrame): void {
		for (const listener of [...this.frameListeners]) listener(frame);
	}

	onFrame(listener: (frame: ServerFrame) => void): () => void {
		this.frameListeners.add(listener);
		return () => this.frameListeners.delete(listener);
	}

	onState(listener: (state: ConnState) => void): () => void {
		this.stateListeners.add(listener);
		return () => this.stateListeners.delete(listener);
	}

	private handle(frame: ServerFrame): void {
		switch (frame.type) {
			case "pong":
				return;
			case "hello":
				this.local = frame.local === true;
				this.loginKind = !frame.authRequired ? "none" : (frame.login ?? "token");
				logConn(this.target.label, "hello", { authRequired: !!frame.authRequired, login: this.loginKind, local: this.local, haveToken: !!this.target.token });
				if (!frame.authRequired) return this.opened();
				if (!this.target.token) {
					// Nothing to present: the sign-in screen asks for it and connects again.
					this.stopped = true;
					this.setState("unauthorized");
					this.ws?.close();
					return;
				}
				this.send({ type: "auth", token: this.target.token });
				return;
			case "auth_ok":
				logConn(this.target.label, "auth_ok", { newSession: !!frame.token });
				if (frame.token) this.onSession?.(frame.token);
				return this.opened();
			case "response": {
				const p = this.pending.get(frame.id);
				if (!p) return;
				this.pending.delete(frame.id);
				if (frame.ok) p.resolve(frame.data);
				else p.reject(new Error(frame.error));
				return;
			}
			default:
				for (const l of this.frameListeners) l(frame);
		}
	}

	private opened(): void {
		this.retry = 0;
		for (const sessionId of new Set([...this.subscriptions, ...this.previews])) this.send({ type: "subscribe", sessionId });
		for (const key of this.watches.keys()) {
			const [plugin = "", topic = ""] = key.split("\0");
			this.send({ type: "plugin.watch", plugin, topic });
		}
		this.setState("open");
		const waiters = this.waiters;
		this.waiters = [];
		for (const w of waiters) {
			clearTimeout(w.timer);
			w.resolve();
		}
	}

	/**
	 * Resolves once the socket is open. A request made while the link is down used to queue silently and then fire all at once on
	 * reconnect (the user saw nothing, clicked again, and got every error together); now it fails right away, and a connection that
	 * is still being set up gets a bounded wait.
	 */
	private ready(): Promise<void> {
		if (this.state === "open") return Promise.resolve();
		if (this.state !== "connecting" && this.state !== "idle") return Promise.reject(new OfflineError(tr(M, "offline")));
		return new Promise((resolve, reject) => {
			const waiter = {
				resolve,
				reject,
				timer: setTimeout(() => {
					this.waiters = this.waiters.filter((w) => w !== waiter);
					reject(new OfflineError(tr(M, "offline")));
				}, READY_TIMEOUT_MS),
			};
			this.waiters.push(waiter);
		});
	}

	/** Reconnect now instead of waiting out the backoff (the banner's retry button). */
	retryNow(): void {
		logConn(this.target.label, "retry-now", { state: this.state });
		if (this.state === "open" || this.state === "unauthorized") return;
		this.retry = 0;
		this.connect();
	}

	private send(frame: ClientFrame): void {
		if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(frame));
	}

	private failPending(message: string): void {
		for (const p of this.pending.values()) p.reject(new OfflineError(message));
		this.pending.clear();
		const waiters = this.waiters;
		this.waiters = [];
		for (const w of waiters) {
			clearTimeout(w.timer);
			w.reject(new OfflineError(tr(M, "offline")));
		}
	}

	private setState(state: ConnState): void {
		if (state !== this.state) logConn(this.target.label, "state", { from: this.state, to: state });
		this.state = state;
		for (const l of this.stateListeners) l(state);
	}
}
