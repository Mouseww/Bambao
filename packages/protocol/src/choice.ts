// Choice questions: the model asks the user to pick between options through a tool, and the chat shows them as a panel.
//
// The questions travel as the tool's arguments, so the reply text does not repeat them. Every question gets an
// "other" answer in the UI (free text), which is why the model is told not to add one of its own. The tool's result
// is plain text the model reads; `parseChoiceResult` reads it back for runtimes that do not keep structured details.

/** Name of the tool, the same for every runtime (Claude Code shows it as `mcp__bambao__ask_user`, mapped back to this). */
export const CHOICE_TOOL = "ask_user";
/** Plugin that owns the tool, its RPCs and its live topic. */
export const CHOICE_PLUGIN = "choice";
/** Topic carrying the open questions of every session (`ChoicePending[]`). */
export const CHOICE_TOPIC = "pending";

export const CHOICE_MAX_QUESTIONS = 4;
export const CHOICE_MIN_OPTIONS = 2;
export const CHOICE_MAX_OPTIONS = 6;
const MAX_QUESTION_CHARS = 300;
const MAX_HEADER_CHARS = 16;
const MAX_LABEL_CHARS = 80;
const MAX_DESCRIPTION_CHARS = 160;
const MAX_ANSWER_CHARS = 2000;

export interface ChoiceOption {
	label: string;
	description?: string;
}

export interface ChoiceQuestion {
	question: string;
	/** Short name for the page tab when several questions are asked at once. */
	header?: string;
	options: ChoiceOption[];
}

/** A question waiting for the user, as the server keeps it. One per session at most. */
export interface ChoicePending {
	id: string;
	sessionId: string;
	questions: ChoiceQuestion[];
	at: number;
}

export interface ChoiceAnswer {
	question: string;
	header?: string;
	answer: string;
	/** Typed under "other" instead of picked from the options. */
	other: boolean;
}

export type ChoiceOutcome =
	| { kind: "answered"; answers: ChoiceAnswer[] }
	/** The user wrote in the chat box instead of using the panel. */
	| { kind: "replied"; text: string }
	| { kind: "cancelled" }
	/** Nobody could answer (an unattended run): the model decides on its own. */
	| { kind: "unattended" };

const clip = (value: unknown, max: number): string => (typeof value === "string" ? value.trim().slice(0, max) : "");
/** Options the model wrote for "other" itself: the panel always offers one, so these would show twice. */
const OTHER_LABEL = /^(其他|其它|其他[（(].*[)）]|other|others|something else|自定义)$/i;

/** The questions of a tool call, cleaned; throws with a message the model can act on when they are unusable. */
export function parseChoiceQuestions(input: unknown): ChoiceQuestion[] {
	const raw = (input as { questions?: unknown } | null)?.questions;
	if (!Array.isArray(raw) || raw.length === 0) throw new Error("Pass `questions`: 1 to 4 questions, each with 2 to 6 options.");
	if (raw.length > CHOICE_MAX_QUESTIONS) throw new Error(`Ask at most ${CHOICE_MAX_QUESTIONS} questions at once.`);
	return raw.map((q, i) => {
		const item = (q ?? {}) as { question?: unknown; header?: unknown; options?: unknown };
		const question = clip(item.question, MAX_QUESTION_CHARS);
		if (!question) throw new Error(`Question ${i + 1} has no text.`);
		const seen = new Set<string>();
		const options: ChoiceOption[] = [];
		for (const o of Array.isArray(item.options) ? item.options : []) {
			const entry = typeof o === "string" ? { label: o } : ((o ?? {}) as { label?: unknown; description?: unknown });
			const label = clip(entry.label, MAX_LABEL_CHARS);
			if (!label || OTHER_LABEL.test(label) || seen.has(label)) continue;
			seen.add(label);
			const description = clip(entry.description, MAX_DESCRIPTION_CHARS);
			options.push(description ? { label, description } : { label });
		}
		if (options.length < CHOICE_MIN_OPTIONS) throw new Error(`Question ${i + 1} needs at least ${CHOICE_MIN_OPTIONS} options (the panel adds "other" by itself). For an open question, just ask it in your reply.`);
		const header = clip(item.header, MAX_HEADER_CHARS);
		return { question, ...(header ? { header } : {}), options: options.slice(0, CHOICE_MAX_OPTIONS) };
	});
}

/** One answer per question, cleaned; undefined when any is missing. */
export function parseChoiceAnswers(questions: ChoiceQuestion[], input: unknown): ChoiceAnswer[] | undefined {
	if (!Array.isArray(input) || input.length !== questions.length) return undefined;
	const answers: ChoiceAnswer[] = [];
	for (const [i, q] of questions.entries()) {
		const a = (input[i] ?? {}) as { answer?: unknown; other?: unknown };
		const answer = clip(a.answer, MAX_ANSWER_CHARS);
		if (!answer) return undefined;
		// An "other" answer that happens to match an option is that option.
		const other = a.other === true && !q.options.some((o) => o.label === answer);
		answers.push({ question: q.question, ...(q.header ? { header: q.header } : {}), answer, other });
	}
	return answers;
}

const ARROW = " → ";
const OWN_WORDS = "(in their own words) ";
const ANSWERED = "The user answered:";
const REPLIED = "The user did not pick an option and replied instead:";
const REPLIED_TAIL = "Treat this as their answer and follow it.";
const CANCELLED = "The user dismissed the question without answering.";
const UNATTENDED = "Nobody can answer right now (this run is unattended). Decide yourself: pick the most sensible option and state the assumption in your reply.";

/** The text the model reads as the tool's result. */
export function formatChoiceResult(outcome: ChoiceOutcome): string {
	switch (outcome.kind) {
		case "answered":
			return [ANSWERED, ...outcome.answers.map((a, i) => `${i + 1}. ${oneLine(a.question)}${ARROW}${a.other ? OWN_WORDS : ""}${oneLine(a.answer)}`)].join("\n");
		case "replied":
			return `${REPLIED}\n${outcome.text}\n${REPLIED_TAIL}`;
		case "cancelled":
			return CANCELLED;
		case "unattended":
			return UNATTENDED;
	}
}

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ");

/** Reads `formatChoiceResult` back; undefined for text it did not write. */
export function parseChoiceResult(text: string): ChoiceOutcome | undefined {
	const body = text.trim();
	if (body === CANCELLED) return { kind: "cancelled" };
	if (body === UNATTENDED) return { kind: "unattended" };
	if (body.startsWith(REPLIED)) {
		const rest = body.slice(REPLIED.length).replace(/^\n/, "");
		return { kind: "replied", text: (rest.endsWith(REPLIED_TAIL) ? rest.slice(0, -REPLIED_TAIL.length) : rest).trim() };
	}
	if (!body.startsWith(ANSWERED)) return undefined;
	const answers: ChoiceAnswer[] = [];
	for (const line of body.slice(ANSWERED.length).split("\n")) {
		const m = /^\d+\.\s(.*)$/.exec(line.trim());
		if (!m?.[1]) continue;
		const at = m[1].indexOf(ARROW);
		if (at < 0) continue;
		let answer = m[1].slice(at + ARROW.length);
		const other = answer.startsWith(OWN_WORDS);
		if (other) answer = answer.slice(OWN_WORDS.length);
		answers.push({ question: m[1].slice(0, at), answer, other });
	}
	return answers.length ? { kind: "answered", answers } : undefined;
}
