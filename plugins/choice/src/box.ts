/**
 * The open choice questions, one per session at most. A question waits until the user answers it (in the panel or by
 * writing in the chat box), the run is stopped, or it times out. Kept in memory: a restart ends the run that asked too.
 */
import { type ChoiceAnswer, type ChoiceOutcome, type ChoicePending, type ChoiceQuestion, parseChoiceAnswers } from "@bambao/protocol";

export interface BoxDeps {
	/** The set of open questions changed (published to the clients). */
	changed(pending: ChoicePending[]): void;
	now(): number;
	/** Longest wait before the question gives up. The user is there, so it is long. Default 6 hours. */
	waitMs?: number;
}

export type AnswerInput = { answers: { answer: string; other?: boolean }[] } | { reply: string };
export type AnswerResult = { ok: true } | { ok: false; reason: "gone" | "invalid" };

export interface ChoiceBox {
	ask(sessionId: string, questions: ChoiceQuestion[], signal?: AbortSignal): Promise<ChoiceOutcome>;
	pending(): ChoicePending[];
	answer(id: string, input: AnswerInput): AnswerResult;
}

const MAX_REPLY_CHARS = 4000;

export function createChoiceBox(deps: BoxDeps): ChoiceBox {
	const open = new Map<string, { q: ChoicePending; settle: (o: ChoiceOutcome) => void }>();
	let seq = 0;
	const list = () => [...open.values()].map((w) => w.q).sort((a, b) => a.at - b.at);
	const publish = () => deps.changed(list());

	return {
		ask(sessionId, questions, signal) {
			// Asking again replaces the earlier question of the session instead of stacking panels.
			for (const w of open.values()) if (w.q.sessionId === sessionId) w.settle({ kind: "cancelled" });
			const q: ChoicePending = { id: `c${++seq}-${deps.now()}`, sessionId, questions, at: deps.now() };
			return new Promise<ChoiceOutcome>((resolve) => {
				const timer = setTimeout(() => settle({ kind: "cancelled" }), deps.waitMs ?? 6 * 60 * 60_000);
				timer.unref?.();
				const onAbort = () => settle({ kind: "cancelled" });
				const settle = (o: ChoiceOutcome) => {
					if (open.get(q.id)?.settle !== settle) return;
					open.delete(q.id);
					clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
					publish();
					resolve(o);
				};
				open.set(q.id, { q, settle });
				if (signal?.aborted) return onAbort();
				signal?.addEventListener("abort", onAbort, { once: true });
				publish();
			});
		},
		pending: list,
		answer(id, input) {
			const w = open.get(id);
			// Already answered (another device was first), stopped, or from before a restart.
			if (!w) return { ok: false, reason: "gone" };
			if ("reply" in input) {
				const text = String(input.reply ?? "").trim().slice(0, MAX_REPLY_CHARS);
				if (!text) return { ok: false, reason: "invalid" };
				w.settle({ kind: "replied", text });
				return { ok: true };
			}
			const answers: ChoiceAnswer[] | undefined = parseChoiceAnswers(w.q.questions, input.answers);
			if (!answers) return { ok: false, reason: "invalid" };
			w.settle({ kind: "answered", answers });
			return { ok: true };
		},
	};
}
