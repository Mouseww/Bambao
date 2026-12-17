// The protocol two devices speak inside an E2E session (docs/own-device-models-phase1.md §2): requests, answers,
// streamed events and cancellation, as plaintext JSON; anything over 256 KiB travels in parts. One PeerRpc per peer
// session: it is closed (and a new one made) whenever that session ends.

export const PEER_RPC_TIMEOUT_MS = 30_000;
/** Plaintext frames larger than this (UTF-8 bytes) are sent in parts. */
export const PART_THRESHOLD = 256 * 1024;
/** Characters per part: even all-escaped JSON stays well under the Center's 1 MiB frame limit after encryption. */
const PART_CHARS = 64 * 1024;
/** Messages one peer may have half-assembled from parts at once. */
export const MAX_ASSEMBLING = 8;
/** Characters one peer may have buffered across all half-assembled messages. */
export const MAX_BUFFERED_CHARS = 32 * 1024 * 1024;

export interface PeerRpcErrorBody {
	code: string;
	message: string;
}

export type PeerFrame =
	| { id: string; type: "req"; method: string; params: unknown }
	| { id: string; type: "res"; result: unknown }
	| { id: string; type: "res"; error: PeerRpcErrorBody }
	| { id: string; type: "event"; data: unknown }
	| { id: string; type: "cancel" }
	/** `of` names the inner frame's type, so an over-limit message can be refused to the right side; absent from older peers. */
	| { id: string; type: "part"; seq: number; last: boolean; chunk: string; of?: "req" | "res" | "event" | "cancel" };

export class PeerRpcError extends Error {
	readonly code: string;
	constructor(code: string, message = code) {
		super(message);
		this.code = code;
	}
}

export interface PeerCallContext {
	/** The device that called. */
	peerId: string;
	/** Aborted when the caller cancels, times out or goes away. */
	signal: AbortSignal;
	/** Streams an event to the caller before the answer (steps 2 and 3). */
	emit(data: unknown): void;
}

export interface PeerMethod {
	handler: (params: unknown, ctx: PeerCallContext) => unknown;
	/** Answered even while this device is not open to the others (`ping`). */
	always?: boolean;
}

export interface PeerRpcOptions {
	peerId: string;
	/** Sends one plaintext frame through the E2E session. */
	send: (text: string) => void;
	methods: () => ReadonlyMap<string, PeerMethod>;
	/** Whether this device currently serves the user's other devices. */
	isOpen: () => boolean;
	timeoutMs?: number;
	/** A request to the peer timed out (the session is probably dead). */
	onTimeout?: () => void;
	log?: (msg: string) => void;
}

export interface RequestOptions {
	timeoutMs?: number;
	/** No fixed deadline (streams, which watch for idleness themselves); cancel through `signal`. */
	noTimeout?: boolean;
	signal?: AbortSignal;
	onEvent?: (data: unknown) => void;
}

interface Pending {
	resolve: (v: unknown) => void;
	reject: (e: Error) => void;
	timer: ReturnType<typeof setTimeout> | undefined;
	onEvent?: (data: unknown) => void;
	cleanup: () => void;
}

const errorBody = (err: unknown): PeerRpcErrorBody => {
	const e = err as { code?: unknown; message?: unknown } | undefined;
	return { code: typeof e?.code === "string" && e.code ? e.code : "internal", message: typeof e?.message === "string" ? e.message : String(err) };
};

function isFrame(v: unknown): v is PeerFrame {
	if (!v || typeof v !== "object") return false;
	const f = v as Record<string, unknown>;
	return typeof f.id === "string" && typeof f.type === "string";
}

export class PeerRpc {
	private readonly opts: PeerRpcOptions;
	private seq = 0;
	private closed = false;
	private readonly pending = new Map<string, Pending>();
	private readonly inbound = new Map<string, AbortController>();
	private readonly parts = new Map<string, { next: number; chunks: string[]; size: number }>();
	private buffered = 0;

	constructor(opts: PeerRpcOptions) {
		this.opts = opts;
	}

	request(method: string, params: unknown, options: RequestOptions = {}): Promise<unknown> {
		if (this.closed) return Promise.reject(new PeerRpcError("device_offline"));
		const id = `r${++this.seq}`;
		return new Promise<unknown>((resolve, reject) => {
			const onAbort = () => {
				this.settle(id)?.reject(new PeerRpcError("cancelled"));
				this.write({ id, type: "cancel" });
			};
			const timer = options.noTimeout
				? undefined
				: setTimeout(() => {
						this.settle(id)?.reject(new PeerRpcError("timeout"));
						this.write({ id, type: "cancel" });
						this.opts.onTimeout?.();
					}, options.timeoutMs ?? this.opts.timeoutMs ?? PEER_RPC_TIMEOUT_MS);
			if (options.signal?.aborted) {
				clearTimeout(timer);
				return reject(new PeerRpcError("cancelled"));
			}
			options.signal?.addEventListener("abort", onAbort, { once: true });
			this.pending.set(id, {
				resolve,
				reject,
				timer,
				...(options.onEvent ? { onEvent: options.onEvent } : {}),
				cleanup: () => options.signal?.removeEventListener("abort", onAbort),
			});
			this.write({ id, type: "req", method, params });
		});
	}

	/** Feeds one decrypted plaintext frame from the peer. */
	receive(text: string): void {
		if (this.closed) return;
		let raw: unknown;
		try {
			raw = JSON.parse(text);
		} catch {
			return;
		}
		if (!isFrame(raw)) return;
		const f = raw;
		switch (f.type) {
			case "part":
				return this.receivePart(f);
			case "req":
				return void this.serve(f.id, String(f.method), f.params);
			case "res": {
				const p = this.settle(f.id);
				if (!p) return;
				if ("error" in f && f.error) p.reject(new PeerRpcError(String(f.error.code ?? "internal"), String(f.error.message ?? f.error.code ?? "")));
				else p.resolve("result" in f ? f.result : null);
				return;
			}
			case "event":
				try {
					this.pending.get(f.id)?.onEvent?.(f.data);
				} catch (err) {
					this.opts.log?.(`[devices] event listener for ${f.id} failed: ${String(err)}`);
				}
				return;
			case "cancel":
				this.inbound.get(f.id)?.abort();
				this.inbound.delete(f.id);
				return;
		}
	}

	/** Fails every waiting request with `code` and stops every call being served for the peer. */
	close(code = "device_offline"): void {
		if (this.closed) return;
		this.closed = true;
		for (const id of [...this.pending.keys()]) this.settle(id)?.reject(new PeerRpcError(code));
		for (const c of this.inbound.values()) c.abort();
		this.inbound.clear();
		this.parts.clear();
		this.buffered = 0;
	}

	private settle(id: string): Pending | undefined {
		const p = this.pending.get(id);
		if (!p) return undefined;
		this.pending.delete(id);
		clearTimeout(p.timer);
		p.cleanup();
		return p;
	}

	private receivePart(f: Extract<PeerFrame, { type: "part" }>): void {
		const existing = this.parts.get(f.id);
		if (f.seq !== (existing?.next ?? 0) || typeof f.chunk !== "string") {
			this.dropParts(f.id);
			return;
		}
		if (!existing && !f.last && this.parts.size >= MAX_ASSEMBLING) return this.refuseParts(f);
		if (this.buffered + f.chunk.length > MAX_BUFFERED_CHARS) {
			this.dropParts(f.id);
			return this.refuseParts(f);
		}
		const acc = existing ?? { next: 0, chunks: [], size: 0 };
		acc.next++;
		acc.chunks.push(f.chunk);
		acc.size += f.chunk.length;
		this.buffered += f.chunk.length;
		if (!f.last) {
			this.parts.set(f.id, acc);
			return;
		}
		this.dropParts(f.id);
		this.receive(acc.chunks.join(""));
	}

	private dropParts(id: string): void {
		const acc = this.parts.get(id);
		if (!acc) return;
		this.parts.delete(id);
		this.buffered -= acc.size;
	}

	/** Too much at once: an answer fails our own request, anything else that may be a request is answered with an error. */
	private refuseParts(f: Extract<PeerFrame, { type: "part" }>): void {
		this.opts.log?.(`[devices] refused an over-limit message ${f.id} from ${this.opts.peerId}`);
		if (f.of === "res") return void this.settle(f.id)?.reject(new PeerRpcError("too_large"));
		if (f.of === "event" || f.of === "cancel") return;
		this.write({ id: f.id, type: "res", error: { code: "too_large", message: "Message too large" } });
	}

	private async serve(id: string, method: string, params: unknown): Promise<void> {
		if (this.inbound.has(id)) return this.write({ id, type: "res", error: { code: "duplicate_id", message: "A request with this id is still running" } });
		const def = this.opts.methods().get(method);
		if (!def) return this.write({ id, type: "res", error: { code: "unknown_method", message: method } });
		if (!def.always && !this.opts.isOpen()) return this.write({ id, type: "res", error: { code: "not_open", message: "This device is not open to your other devices" } });
		const controller = new AbortController();
		this.inbound.set(id, controller);
		const ctx: PeerCallContext = {
			peerId: this.opts.peerId,
			signal: controller.signal,
			emit: (data) => {
				if (!controller.signal.aborted) this.write({ id, type: "event", data });
			},
		};
		let frame: PeerFrame;
		try {
			frame = { id, type: "res", result: (await def.handler(params, ctx)) ?? null };
		} catch (err) {
			frame = { id, type: "res", error: errorBody(err) };
		}
		// A cancelled call is not answered: the caller has already given up on it.
		if (controller.signal.aborted) return;
		this.inbound.delete(id);
		this.write(frame);
	}

	private write(frame: PeerFrame): void {
		if (this.closed) return;
		const text = JSON.stringify(frame);
		if (Buffer.byteLength(text, "utf8") <= PART_THRESHOLD) return this.opts.send(text);
		for (let i = 0, seq = 0; i < text.length; i += PART_CHARS, seq++) {
			this.opts.send(JSON.stringify({ id: frame.id, type: "part", seq, last: i + PART_CHARS >= text.length, chunk: text.slice(i, i + PART_CHARS), of: frame.type as Exclude<PeerFrame["type"], "part"> } satisfies PeerFrame));
		}
	}
}
