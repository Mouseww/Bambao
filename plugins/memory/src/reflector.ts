// The background learner: reads what was said in chats, asks a model what is worth remembering about the user,
// and applies the answer to the profile through the same checks a person's edit goes through.
import { randomUUID } from "node:crypto";
import type { PluginContext, SessionSignal } from "@bambao/plugin-sdk";
import { PROFILE_SECTIONS, type ChatMessage, type ProfilePatch, type ProfileRun, type ProfileSection, type UserProfile } from "@bambao/protocol";
import { MAX_PER_SECTION, MAX_LINE, applyPatch } from "./profile.ts";
import { learnerAllowed, MAX_RUNS, type ProfileState } from "./profile-plugin.ts";

export const IDLE_MS = 10 * 60_000;
export const BATCH_USER_MESSAGES = 8;
export const SIGNAL_DEBOUNCE_MS = 15_000;
const MIN_IDLE_MESSAGES = 2;
const MESSAGE_CHARS = 1500;
const EVIDENCE_CHARS = 80;
const COMPLETE_TIMEOUT_MS = 90_000;

export const REFLECTOR_SYSTEM = `You keep a short profile of the person using an AI assistant, so the assistant can serve them better next time.
You are given the current profile (each line has an id), new conversation excerpts, and sometimes moments where the person interrupted, redid or stopped the assistant.
Reply with ONE JSON object and nothing else:
{"add":[{"section":"identity|environment|style|focus","text":"...","evidence":"a short quote of the person's own words"}],"replace":[{"id":"...","text":"...","evidence":"..."}],"remove":[{"id":"...","evidence":"..."}],"seen":["id of a line the person brought up again"]}
Rules:
- Only record lasting facts about the person: role, tools and machine, how they like answers to look, what they are working on now. Not one-off tasks, not facts about the code or other people.
- Take only what the person said or clearly showed. Never guess. Interrupting the assistant is a hint about style at most, never a fact on its own.
- A correction ("no, I meant...", "don't do X") may update or remove a line that contradicts it.
- Each text is under ${MAX_LINE} characters, one fact, in the language the person writes in. No secrets, keys, passwords or personal identifiers.
- Fewer is better. If nothing is worth recording reply {}.`;

const textOf = (m: ChatMessage): string => {
	if (m.role === "user") {
		const c = (m as { content: unknown }).content;
		if (typeof c === "string") return c;
		return Array.isArray(c) ? c.map((b) => (b && typeof b === "object" && (b as { type?: string }).type === "text" ? String((b as { text?: unknown }).text ?? "") : "")).join("") : "";
	}
	if (m.role === "assistant") return (m as { content: { type: string; text?: string }[] }).content.map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("");
	return "";
};

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}...` : s);

/** The excerpt the model reads: user and assistant text only, long messages cut. */
export function transcriptOf(messages: ChatMessage[]): { text: string; userCount: number } {
	let userCount = 0;
	const lines: string[] = [];
	for (const m of messages) {
		if (m.role !== "user" && m.role !== "assistant") continue;
		const t = textOf(m).trim();
		if (!t) continue;
		if (m.role === "user") userCount++;
		lines.push(`${m.role === "user" ? "PERSON" : "ASSISTANT"}: ${clip(t, MESSAGE_CHARS)}`);
	}
	return { text: lines.join("\n\n"), userCount };
}

const SIGNAL_LABEL: Record<SessionSignal["kind"], string> = {
	steer: "interrupted the assistant mid-run to say",
	abort: "stopped the assistant mid-run",
	rework: "asked for the last answer to be redone",
	failure: "had a run fail",
};

export function profileForPrompt(profile: UserProfile): string {
	const out: string[] = [];
	if (profile.name) out.push(`name: ${profile.name}`);
	for (const section of PROFILE_SECTIONS) {
		out.push(`[${section}]`);
		const lines = profile.sections[section];
		if (!lines.length) out.push("(empty)");
		for (const l of lines) out.push(`- id=${l.id}${l.pinned ? " (pinned, do not touch)" : ""}: ${l.text}`);
	}
	return out.join("\n");
}

export function buildPrompt(profile: UserProfile, transcript: string, signals: SessionSignal[]): string {
	const moments = signals.map((s) => `- the person ${SIGNAL_LABEL[s.kind]}${s.text ? `: "${clip(s.text, 300)}"` : ""}`);
	return [`Current profile (at most ${MAX_PER_SECTION} lines per section):`, profileForPrompt(profile), "", "New conversation:", transcript, ...(moments.length ? ["", "Moments:", ...moments] : [])].join("\n");
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);
const evidence = (v: unknown): { evidence?: string } => {
	const s = str(v);
	return s ? { evidence: clip(s.trim(), EVIDENCE_CHARS) } : {};
};

/** Reads the model's reply strictly: anything that is not the expected shape is ignored item by item; undefined when it is not JSON at all. */
export function parsePatch(reply: string): ProfilePatch | undefined {
	const start = reply.indexOf("{");
	const end = reply.lastIndexOf("}");
	if (start < 0 || end <= start) return undefined;
	let raw: unknown;
	try {
		raw = JSON.parse(reply.slice(start, end + 1));
	} catch {
		return undefined;
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const o = raw as Record<string, unknown>;
	const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);
	const patch: ProfilePatch = {
		add: list(o.add).flatMap((x) => {
			const text = str(x.text);
			return text && (PROFILE_SECTIONS as readonly unknown[]).includes(x.section) ? [{ section: x.section as ProfileSection, text, ...evidence(x.evidence) }] : [];
		}),
		replace: list(o.replace).flatMap((x) => {
			const id = str(x.id);
			const text = str(x.text);
			return id && text ? [{ id, text, ...evidence(x.evidence) }] : [];
		}),
		remove: list(o.remove).flatMap((x) => {
			const id = str(x.id);
			return id ? [{ id, ...evidence(x.evidence) }] : [];
		}),
		seen: Array.isArray(o.seen) ? o.seen.filter((x): x is string => typeof x === "string") : [],
	};
	return patch;
}

type Trigger = ProfileRun["trigger"];
interface SessionTrack {
	/** Messages of the chat already read. */
	cursor: number;
	/** User messages seen since the last pass. */
	userSince: number;
	signals: SessionSignal[];
	timer?: ReturnType<typeof setTimeout>;
}

export interface ProfileStore {
	read(): Promise<ProfileState>;
	write(fn: (s: ProfileState) => ProfileState): Promise<ProfileState>;
	notify(): void;
}

export interface Reflector {
	/** Runs one pass for a chat now; resolves when it is over. Resolves quietly when the learner is not allowed to run. */
	run(sessionId: string, trigger: Trigger): Promise<void>;
	dispose(): void;
}

export function startReflector(ctx: Pick<PluginContext, "sessions" | "complete" | "log">, store: ProfileStore): Reflector {
	const tracks = new Map<string, SessionTrack>();
	let running = false;
	const track = (id: string): SessionTrack => {
		let t = tracks.get(id);
		if (!t) {
			t = { cursor: 0, userSince: 0, signals: [] };
			tracks.set(id, t);
		}
		return t;
	};
	const schedule = (id: string, ms: number, trigger: Trigger) => {
		const t = track(id);
		if (t.timer) clearTimeout(t.timer);
		t.timer = setTimeout(() => void run(id, trigger), ms);
		t.timer.unref?.();
	};

	async function run(id: string, trigger: Trigger): Promise<void> {
		const t = track(id);
		if (t.timer) clearTimeout(t.timer);
		t.timer = undefined;
		if (running) return;
		running = true;
		try {
			const state = await store.read();
			if (!learnerAllowed(state.settings)) return;
			const messages = await ctx.sessions.messages(id, { afterIndex: t.cursor });
			const { text, userCount } = transcriptOf(messages);
			if (!userCount) return;
			const signals = t.signals;
			const reply = await ctx.complete({ ...(state.settings.model ? { model: state.settings.model } : {}), system: REFLECTOR_SYSTEM, prompt: buildPrompt(state.profile, text, signals), signal: AbortSignal.timeout(COMPLETE_TIMEOUT_MS) });
			const patch = parsePatch(reply);
			if (!patch) {
				ctx.log.warn("profile learner: the reply was not usable");
				return;
			}
			const at = new Date().toISOString();
			let changed = false;
			await store.write((s) => {
				const r = applyPatch(s.profile, patch, { now: at, blocked: s.blocked });
				changed = r.changes.length > 0;
				if (!r.changes.length && !r.dropped.length) return s;
				const entry: ProfileRun = { id: randomUUID().slice(0, 8), at, trigger, readMessages: messages.length, changes: r.changes, dropped: r.dropped };
				return { ...s, profile: r.profile, runs: [entry, ...s.runs].slice(0, MAX_RUNS) };
			});
			t.cursor += messages.length;
			t.userSince = 0;
			t.signals = [];
			if (changed) store.notify();
		} catch (err) {
			ctx.log.warn(`profile learner paused: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			running = false;
		}
	}

	ctx.sessions.onSettled(({ sessionId }) => {
		void ctx.sessions
			.messages(sessionId, { afterIndex: track(sessionId).cursor })
			.then((ms) => {
				const t = track(sessionId);
				const { userCount } = transcriptOf(ms);
				t.userSince = userCount;
				if (userCount >= BATCH_USER_MESSAGES) void run(sessionId, "batch");
				else if (ms.length >= MIN_IDLE_MESSAGES && userCount > 0) schedule(sessionId, IDLE_MS, "idle");
			})
			.catch(() => {});
	});

	ctx.sessions.onSignal((signal) => {
		const t = track(signal.sessionId);
		t.signals = [...t.signals, signal].slice(-10);
		schedule(signal.sessionId, SIGNAL_DEBOUNCE_MS, "signal");
	});

	return {
		run,
		dispose() {
			for (const t of tracks.values()) if (t.timer) clearTimeout(t.timer);
			tracks.clear();
		},
	};
}
