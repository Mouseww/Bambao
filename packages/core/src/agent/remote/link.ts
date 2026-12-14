// A server-to-server connection to another machine's Bambao, speaking the same wire protocol the web client does
// (hello, auth, rpc, subscribe). The other machine is a device the user added with a share credential; this machine
// keeps one link per device and uses it to run a chat there while the chat itself lives here.
import { AppError, type ClientFrame, type RpcMethod, type RpcParams, type RpcResult, type ServerFrame } from "@bambao/protocol";

export type LinkState = "idle" | "connecting" | "open" | "refused" | "closed";

export interface LinkTarget {
	/** `http(s)://host[:port]` of the other machine. */
	url: string;
	token: string;
}

/** Minimal WebSocket surface, so tests can supply a fake. Node's global WebSocket satisfies it. */
export interface SocketLike {
	onopen: ((ev: unknown) => void) | null;
	onmessage: ((ev: { data: unknown }) => void) | null;
	onclose: ((ev: { code?: number }) => void) | null;
	onerror: ((ev: unknown) => void) | null;
	send(data: string): void;
	close(): void;
}
export type SocketFactory = (url: string) => SocketLike;

const defaultFactory: SocketFactory = (url) => new (globalThis as unknown as { WebSocket: new (u: string) => SocketLike }).WebSocket(url);

export const CONNECT_TIMEOUT_MS = 8_000;
export const RPC_TIMEOUT_MS = 30_000;

export function wsUrlOf(url: string): string {
	const u = new URL(url);
	return `${u.protocol === "https:" ? "wss:" : "ws:"}//${u.host}/ws`;
}

interface Pending {
	resolve: (v: unknown) => void;
	reject: (e: Error) => void;
	timer: ReturnType<typeof setTimeout>;
}

export class PeerLink {
	state: LinkState = "idle";
	private socket: SocketLike | undefined;
	private seq = 0;
	private readonly pending = new Map<string, Pending>();
	private readonly subscribed = new Set<string>();
	private readonly frameListeners = new Set<(f: ServerFrame) => void>();
	private readonly stateListeners = new Set<(s: LinkState) => void>();
	private opening: Promise<void> | undefined;

	private readonly target: LinkTarget;
	private readonly factory: SocketFactory;

	constructor(target: LinkTarget, factory: SocketFactory = defaultFactory) {
		this.target = target;
		this.factory = factory;
	}

	onFrame(fn: (f: ServerFrame) => void): () => void {
		this.frameListeners.add(fn);
		return () => this.frameListeners.delete(fn);
	}

	onState(fn: (s: LinkState) => void): () => void {
		this.stateListeners.add(fn);
		return () => this.stateListeners.delete(fn);
	}

	private set(state: LinkState): void {
		if (this.state === state) return;
		this.state = state;
		for (const fn of this.stateListeners) fn(state);
	}

	/** Connects if needed; resolves when authenticated, rejects when the other machine cannot be reached or refuses. */
	ensure(): Promise<void> {
		if (this.state === "open") return Promise.resolve();
		this.opening ??= this.open().finally(() => (this.opening = undefined));
		return this.opening;
	}

	private open(): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			this.set("connecting");
			let settled = false;
			const done = (err?: Error): void => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				if (err) {
					this.drop();
					reject(err);
				} else resolve();
			};
			const timer = setTimeout(() => {
				this.set("closed");
				done(new AppError("deviceUnreachable"));
			}, CONNECT_TIMEOUT_MS);
			let ws: SocketLike;
			try {
				ws = this.factory(wsUrlOf(this.target.url));
			} catch {
				this.set("closed");
				return done(new AppError("deviceUnreachable"));
			}
			this.socket = ws;
			ws.onerror = () => undefined;
			ws.onclose = () => {
				if (this.socket !== ws) return;
				this.socket = undefined;
				this.failPending(new AppError("deviceUnreachable"));
				if (this.state !== "refused") this.set("closed");
				done(new AppError(this.state === "refused" ? "deviceRefused" : "deviceUnreachable"));
			};
			ws.onmessage = (ev) => {
				let frame: ServerFrame;
				try {
					frame = JSON.parse(String(ev.data)) as ServerFrame;
				} catch {
					return;
				}
				if (frame.type === "hello") {
					if (frame.authRequired) this.send({ type: "auth", token: this.target.token });
					else this.opened(done);
					return;
				}
				if (frame.type === "auth_ok") return this.opened(done);
				if (frame.type === "login_failed") {
					this.set("refused");
					ws.close();
					return;
				}
				this.handle(frame);
			};
		});
	}

	private opened(done: (err?: Error) => void): void {
		this.set("open");
		// Everything we were listening to before a reconnect is asked for again.
		for (const sessionId of this.subscribed) this.send({ type: "subscribe", sessionId });
		done();
	}

	private handle(frame: ServerFrame): void {
		if (frame.type === "response") {
			const p = this.pending.get(frame.id);
			if (!p) return;
			this.pending.delete(frame.id);
			clearTimeout(p.timer);
			if (frame.ok) p.resolve(frame.data);
			else p.reject(new Error(frame.error));
			return;
		}
		// A refused token shows up as an error frame followed by a close.
		if (frame.type === "error" && this.state !== "open") this.set("refused");
		for (const fn of this.frameListeners) {
			try {
				fn(frame);
			} catch {
				/* a listener must not break the link */
			}
		}
	}

	private send(frame: ClientFrame): void {
		this.socket?.send(JSON.stringify(frame));
	}

	async rpc<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
		await this.ensure();
		const id = `l${++this.seq}`;
		return new Promise<RpcResult<M>>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new AppError("deviceUnreachable"));
			}, RPC_TIMEOUT_MS);
			this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
			this.send({ type: "rpc", id, method, params } as ClientFrame);
		});
	}

	subscribe(sessionId: string): void {
		this.subscribed.add(sessionId);
		if (this.state === "open") this.send({ type: "subscribe", sessionId });
	}

	unsubscribe(sessionId: string): void {
		this.subscribed.delete(sessionId);
		if (this.state === "open") this.send({ type: "unsubscribe", sessionId });
	}

	private failPending(err: Error): void {
		for (const [id, p] of this.pending) {
			clearTimeout(p.timer);
			p.reject(err);
			this.pending.delete(id);
		}
	}

	private drop(): void {
		const ws = this.socket;
		this.socket = undefined;
		if (ws) {
			ws.onclose = null;
			ws.onmessage = null;
			try {
				ws.close();
			} catch {
				/* already closed */
			}
		}
	}

	close(): void {
		this.drop();
		this.failPending(new AppError("deviceUnreachable"));
		this.subscribed.clear();
		this.set("closed");
	}
}
