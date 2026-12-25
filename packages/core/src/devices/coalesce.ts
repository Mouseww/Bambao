// The Center relays a limited number of frames per second on one device link and drops the rest, so B must not send
// one frame per token: consecutive deltas of one block are joined and leave at most once per interval.
import type { WireEvent } from "./pi-wire.ts";

export const DELTA_FLUSH_MS = 100;

type Delta = Extract<WireEvent, { type: "text_delta" | "thinking_delta" | "toolcall_delta" }>;

const isDelta = (e: WireEvent): e is Delta => e.type === "text_delta" || e.type === "thinking_delta" || e.type === "toolcall_delta";

export interface Coalescer {
	push: (e: WireEvent) => void;
	/** Sends whatever is still held. */
	flush: () => void;
}

/** A delta after a quiet interval goes at once; later ones are held. Any other event sends the held one first, so order is kept. */
export function coalesceDeltas(emit: (e: WireEvent) => void, ms = DELTA_FLUSH_MS): Coalescer {
	let held: Delta | undefined;
	/** Running while the last delta frame is younger than the interval. */
	let timer: ReturnType<typeof setTimeout> | undefined;

	const take = (): void => {
		const e = held;
		held = undefined;
		if (e) emit(e);
	};
	const cool = (): void => {
		timer = setTimeout(() => {
			timer = undefined;
			if (!held) return;
			take();
			cool();
		}, ms);
		timer.unref?.();
	};
	const flush = (): void => {
		if (timer) clearTimeout(timer);
		timer = undefined;
		take();
	};
	const push = (e: WireEvent): void => {
		if (!isDelta(e)) {
			flush();
			return emit(e);
		}
		if (held && held.type === e.type && held.contentIndex === e.contentIndex) {
			held = { ...held, delta: held.delta + e.delta };
			return;
		}
		take();
		if (timer) {
			held = e;
			return;
		}
		emit(e);
		cool();
	};
	return { push, flush };
}
