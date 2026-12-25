import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createJsonStore } from "@bambao/plugin-sdk";
import { THINKING_LEVELS, type ModelRef, type ThinkingLevel } from "@bambao/protocol";
import { DEV_PRESETS, PRESETS, presetBot, TEMPLATES } from "./presets.ts";
import {
	BOT_SHAPES,
	type Bot,
	type BotAccess,
	type BotShape,
	DEFAULT_MAX_HOPS,
	type Group,
	type GroupAccess,
	type GroupMessage,
	type GroupMode,
	MAX_HOPS_LIMIT,
	MAX_MESSAGES,
	MAX_TEXT,
	type PersonaParts,
} from "./types.ts";

/** Legacy single-file format (messages/<id>.json), migrated to JSONL on first use. */
interface LegacyMessageFile {
	list: GroupMessage[];
	last?: number;
}

/**
 * Messages of one group, kept as append-only JSONL: `<id>.jsonl` holds the recent ones (what bots and the UI read),
 * `<id>.archive.jsonl` the older ones moved out when the recent file grows past MAX_MESSAGES. Nothing is dropped.
 * `<id>.meta.json` remembers the highest seq given out across a clear.
 */
interface MessageLog {
	list: GroupMessage[];
	last: number;
	/** Serialises writes to this group's files. */
	chain: Promise<unknown>;
}

const parseLines = (raw: string): GroupMessage[] => {
	const out: GroupMessage[] = [];
	for (const line of raw.split("\n")) {
		if (!line.trim()) continue;
		try {
			out.push(JSON.parse(line) as GroupMessage);
		} catch {
			// A half-written last line after a crash: skip it.
		}
	}
	return out;
};
const toLines = (list: readonly GroupMessage[]) => list.map((m) => JSON.stringify(m)).join("\n") + (list.length ? "\n" : "");
const readIf = (file: string) => readFile(file, "utf8").catch(() => "");
const TRUNCATED = "\n…（内容过长，已截断）";

export class InputError extends Error {}

const newId = () => randomUUID().slice(0, 8);
const ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/** Ids arrive from clients and become file names: only plain tokens are accepted. */
export function validId(value: unknown): string {
	const id = String(value ?? "");
	if (!ID_RE.test(id)) throw new InputError("bad id");
	return id;
}

const text = (value: unknown, max: number): string => (typeof value === "string" ? value.trim().slice(0, max) : "");

function model(value: unknown): ModelRef | undefined {
	if (!value || typeof value !== "object") return undefined;
	const m = value as Record<string, unknown>;
	const provider = text(m.provider, 200);
	const id = text(m.id, 200);
	return provider && id ? { provider, id } : undefined;
}

export const mode = (value: unknown): GroupMode => (value === "all" || value === "mention" ? value : "host");

/** Largest avatar picture kept on a bot (a data URL; the client crops it square and shrinks it first). */
export const MAX_IMAGE = 200_000;
const IMAGE_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
/** An avatar picture as the client sent it: the data URL, "" to remove, undefined when it is not usable. */
export function cleanImage(value: unknown): string | undefined {
	if (value === "") return "";
	if (typeof value !== "string" || value.length > MAX_IMAGE || !IMAGE_RE.test(value)) return undefined;
	return value;
}
export const access = (value: unknown): GroupAccess => (value === "edits" || value === "full" ? value : "readonly");
/** A member's own limit, when it names a valid level. */
const botAccess = (value: unknown): BotAccess | undefined => (value === "readonly" || value === "edits" || value === "full" ? value : undefined);
const LEVELS: readonly GroupAccess[] = ["readonly", "edits", "full"];
/** What a member may do in a group: the lower of the two levels; a member without its own level follows the group. */
export function effectiveAccess(group: GroupAccess, bot: BotAccess | undefined): GroupAccess {
	return bot && LEVELS.indexOf(bot) < LEVELS.indexOf(group) ? bot : group;
}
export const hops = (value: unknown): number => {
	const n = Math.round(Number(value));
	return Number.isFinite(n) ? Math.min(MAX_HOPS_LIMIT, Math.max(1, n)) : DEFAULT_MAX_HOPS;
};

/** A bot as the client sent it, cleaned. Throws when it has no name. */
export function cleanBot(input: unknown, existing: Bot | undefined, now: number): Bot {
	const b = (input ?? {}) as Record<string, unknown>;
	const name = text(b.name, 24).replace(/[@\s]+/g, "");
	if (!name) throw new InputError("bot needs a name");
	const m = model(b.model);
	// An absent picture keeps the old one; "" removes it; a bad one is refused.
	const sent = b.image === undefined ? existing?.image : cleanImage(b.image);
	if (b.image !== undefined && b.image !== "" && sent === undefined) throw new InputError("bad image");
	const image = sent || undefined;
	const link = marketLink(b.market, existing?.market);
	const parts = cleanParts(b.parts, existing?.parts);
	const shape = b.shape === undefined ? existing?.shape : BOT_SHAPES.includes(b.shape as BotShape) ? (b.shape as BotShape) : undefined;
	const trial = b.trial === undefined ? existing?.trial : b.trial === true;
	const rawHue = b.hue === undefined ? existing?.hue : b.hue === null ? undefined : Number(b.hue);
	const hue = rawHue !== undefined && Number.isFinite(rawHue) ? ((Math.round(rawHue) % 360) + 360) % 360 : undefined;
	return {
		id: existing?.id ?? newId(),
		name,
		...(image ? { image } : {}),
		...(hue !== undefined ? { hue } : {}),
		intro: text(b.intro, 120),
		persona: parts ? joinParts(parts).slice(0, MAX_TEXT) : text(b.persona, MAX_TEXT),
		...(parts ? { parts } : {}),
		...(shape ? { shape } : {}),
		...(trial ? { trial: true } : {}),
		...(text(b.modeId, 100) ? { modeId: text(b.modeId, 100) } : {}),
		...(m ? { model: m } : {}),
		...(THINKING_LEVELS.includes(b.thinking as ThinkingLevel) ? { thinking: b.thinking as ThinkingLevel } : {}),
		...(b.runtime === "claude-code" || b.runtime === "codex" ? { runtime: b.runtime } : {}),
		...(existing?.preset ? { preset: existing.preset } : {}),
		...botAccessField(b.access, existing, Boolean(link)),
		...(link ? { market: link } : {}),
		createdAt: existing?.createdAt ?? now,
	};
}

/** A bot's access as sent: absent keeps the old one, anything that is not a level clears it. A member just added from the market starts without one, whatever came with it. */
function botAccessField(raw: unknown, existing: Bot | undefined, market: boolean): { access?: BotAccess } {
	if (market && !existing) return {};
	const next = raw === undefined ? existing?.access : botAccess(raw);
	return next ? { access: next } : {};
}

/** Persona parts: absent keeps the old ones, null removes them, otherwise each part is trimmed and empty ones dropped. */
function cleanParts(raw: unknown, existing: PersonaParts | undefined): PersonaParts | undefined {
	if (raw === undefined) return existing;
	if (!raw || typeof raw !== "object") return undefined;
	const o = raw as Record<string, unknown>;
	const out: PersonaParts = {};
	for (const k of ["rules", "duty", "task"] as const) {
		const v = text(o[k], MAX_TEXT);
		if (v) out[k] = v;
	}
	return Object.keys(out).length ? out : undefined;
}

/** A private chat's title: the first words of its first message. */
export function titleOf(message: string): string {
	const line = message.replace(/\s+/g, " ").trim();
	return line.length > 20 ? `${line.slice(0, 20)}...` : line;
}

/** What a persona in three parts reads as to the model: the parts in order, blank line between. */
export function joinParts(p: PersonaParts): string {
	return [p.rules, p.duty, p.task].filter(Boolean).join("\n\n");
}

/** The market link: an absent field keeps the old one, null removes it, anything malformed is dropped. */
function marketLink(raw: unknown, existing: Bot["market"]): Bot["market"] {
	if (raw === undefined) return existing;
	const o = raw as { id?: unknown; version?: unknown; mine?: unknown } | null;
	if (!o || typeof o !== "object" || typeof o.id !== "string" || !/^[0-9a-f-]{36}$/i.test(o.id)) return undefined;
	const version = Number(o.version);
	return Number.isInteger(version) && version > 0 ? { id: o.id, version, mine: o.mine === true } : undefined;
}

/** Bots saved before avatars became pictures carry an emoji `avatar`; it is simply not part of the bot any more. */
function dropLegacy(b: Bot): Bot {
	if (!("avatar" in b)) return b;
	const { avatar: _gone, ...rest } = b as Bot & { avatar?: unknown };
	return rest;
}

export interface GroupsStore {
	readonly roomsDir: string;
	roomDir(id: string): string;
	bots(): Promise<Bot[]>;
	saveBot(input: unknown): Promise<Bot>;
	removeBot(id: string): Promise<void>;
	groups(): Promise<Group[]>;
	group(id: string): Promise<Group | undefined>;
	createGroup(input: { name?: unknown; topic?: unknown; members?: unknown; mode?: unknown; template?: unknown; kind?: unknown }): Promise<Group>;
	/** The private chat with one member: the existing one, or a new two-person group. */
	/** The newest private chat with a member (made on first use); `fresh` always starts another. */
	directGroup(botId: string, fresh?: boolean): Promise<Group>;
	/** Removes trial bots left over from a run that ended without finishing the trial. */
	purgeTrials(): Promise<void>;
	updateGroup(id: string, fn: (g: Group) => Group): Promise<Group | undefined>;
	removeGroup(id: string): Promise<boolean>;
	/** The recent messages (at most MAX_MESSAGES). */
	messages(id: string): Promise<GroupMessage[]>;
	/** Every message, archived ones first. */
	allMessages(id: string): Promise<GroupMessage[]>;
	append(id: string, msg: Omit<GroupMessage, "id" | "seq" | "at">): Promise<GroupMessage>;
	clearMessages(id: string): Promise<void>;
	/** Drop one message from the recent file; false when it is not there. */
	removeMessage(id: string, seq: number): Promise<boolean>;
}

export function createGroupsStore(dataDir: string, now: () => number = Date.now): GroupsStore {
	const roomsDir = join(dataDir, "rooms");
	mkdirSync(roomsDir, { recursive: true });
	const roomDir = (id: string) => join(roomsDir, validId(id));

	// Presets are seeded once; a user who deletes them all keeps an empty list. The development roles come in later, once, for members seeded before they existed.
	const botStore = createJsonStore<{ seeded?: boolean; seededDev?: boolean; list: Bot[] }>(join(dataDir, "bots.json"), () => ({ list: [] }));
	const groupStore = createJsonStore<{ list: Group[] }>(join(dataDir, "groups.json"), () => ({ list: [] }));
	const msgDir = join(dataDir, "messages");
	const logs = new Map<string, Promise<MessageLog>>();
	const files = (id: string) => {
		const key = validId(id);
		return { active: join(msgDir, `${key}.jsonl`), archive: join(msgDir, `${key}.archive.jsonl`), meta: join(msgDir, `${key}.meta.json`), legacy: join(msgDir, `${key}.json`) };
	};
	const loadLog = async (id: string): Promise<MessageLog> => {
		const f = files(id);
		await mkdir(msgDir, { recursive: true });
		if (!existsSync(f.active) && existsSync(f.legacy)) {
			try {
				const old = JSON.parse(await readFile(f.legacy, "utf8")) as LegacyMessageFile;
				const all = old.list ?? [];
				const keep = all.slice(-MAX_MESSAGES);
				const older = all.slice(0, all.length - keep.length);
				if (older.length) await appendFile(f.archive, toLines(older));
				await writeFile(f.active, toLines(keep));
				await writeFile(f.meta, JSON.stringify({ last: Math.max(old.last ?? 0, all[all.length - 1]?.seq ?? 0) }));
			} catch {
				// An unreadable legacy file is left alone and treated as empty.
			}
			await rm(f.legacy, { force: true });
		}
		const list = parseLines(await readIf(f.active));
		let metaLast = 0;
		try {
			metaLast = Number((JSON.parse(await readIf(f.meta)) as { last?: number }).last) || 0;
		} catch {
			// no meta yet
		}
		return { list, last: Math.max(metaLast, list[list.length - 1]?.seq ?? 0), chain: Promise.resolve() };
	};
	const log = (id: string): Promise<MessageLog> => {
		const key = validId(id);
		let p = logs.get(key);
		if (!p) {
			p = loadLog(key);
			logs.set(key, p);
			p.catch(() => logs.delete(key));
		}
		return p;
	};
	/** Runs `fn` after earlier writes to the same group have finished. */
	const exclusive = async <T>(id: string, fn: (l: MessageLog) => Promise<T>): Promise<T> => {
		const l = await log(id);
		const run = l.chain.then(() => fn(l));
		l.chain = run.catch(() => undefined);
		return run;
	};

	const bots = async (): Promise<Bot[]> => {
		// Read on every step of a round: one read when there is nothing to seed.
		const cur = await botStore.read();
		if (cur.seeded && cur.seededDev) return cur.list.map(dropLegacy);
		const seeded = await botStore.update((c) => {
			const list = c.seeded ? c.list : [...c.list, ...PRESETS.map((p) => presetBot(p, newId(), now()))];
			if (c.seededDev) return { ...c, seeded: true, list };
			// Runs once per store, so a development role the user deletes later stays deleted; a name already in use is left alone.
			const taken = new Set(list.map((b) => b.name.toLowerCase()));
			const added = DEV_PRESETS.filter((p) => !taken.has(p.name.toLowerCase())).map((p) => presetBot(p, newId(), now()));
			return { ...c, seeded: true, seededDev: true, list: [...list, ...added] };
		});
		return seeded.list.map(dropLegacy);
	};

	return {
		roomsDir,
		roomDir,
		bots,
		async saveBot(input) {
			const all = await bots();
			const rawId = (input as { id?: unknown } | undefined)?.id;
			const existing = rawId ? all.find((b) => b.id === String(rawId)) : undefined;
			if (rawId && !existing) throw new InputError("no such bot");
			const bot = cleanBot(input, existing, now());
			if (all.some((b) => b.id !== bot.id && b.name.toLowerCase() === bot.name.toLowerCase())) throw new InputError("name taken");
			await botStore.update((c) => ({ ...c, list: existing ? c.list.map((b) => (b.id === bot.id ? bot : b)) : [...c.list, bot] }));
			return bot;
		},
		async removeBot(id) {
			await bots();
			await botStore.update((c) => ({ ...c, list: c.list.filter((b) => b.id !== id) }));
			// A private chat with the removed member has nothing left to be; its messages go with it (the folder stays, like any deleted group).
			const direct = (await groupStore.read()).list.filter((g) => g.kind === "direct" && g.members.includes(id)).map((g) => g.id);
			await groupStore.update((c) => ({ list: c.list.filter((g) => !direct.includes(g.id)).map((g) => (g.members.includes(id) ? { ...g, members: g.members.filter((m) => m !== id), updatedAt: now() } : g)) }));
			for (const gid of direct) for (const file of Object.values(files(gid))) await rm(file, { force: true });
		},
		async directGroup(botId, fresh = false) {
			const all = await bots();
			const bot = all.find((b) => b.id === botId);
			if (!bot) throw new InputError("no such bot");
			const mine = (await groupStore.read()).list.filter((g) => g.kind === "direct" && g.members.length === 1 && g.members[0] === botId);
			const existing = mine.find((g) => !g.archived) ?? mine[0];
			if (existing && !fresh) return existing;
			const g: Group = {
				id: newId(),
				kind: "direct",
				name: bot.name,
				topic: bot.intro,
				members: [botId],
				mode: "host",
				// A private chat goes as far as the member itself is allowed; a member on trial stays read-only.
				access: bot.trial ? "readonly" : (bot.access ?? "readonly"),
				// A bot on trial never reaches the web or MCP tools.
				...(bot.trial ? { network: false, mcp: false } : {}),
				maxHops: DEFAULT_MAX_HOPS,
				sessions: {},
				cursor: {},
				createdAt: now(),
				updatedAt: now(),
			};
			mkdirSync(roomDir(g.id), { recursive: true });
			await groupStore.update((c) => (!fresh && c.list.some((x) => x.kind === "direct" && x.members[0] === botId) ? c : { list: [g, ...c.list] }));
			return (await groupStore.read()).list.find((x) => x.id === g.id) ?? ((await groupStore.read()).list.find((x) => x.kind === "direct" && x.members[0] === botId) as Group);
		},
		async purgeTrials() {
			for (const b of await bots()) if (b.trial) await this.removeBot(b.id);
		},
		async groups() {
			return (await groupStore.read()).list;
		},
		async group(id) {
			return (await groupStore.read()).list.find((g) => g.id === id);
		},
		async createGroup(input) {
			const all = await bots();
			const template = TEMPLATES.find((t) => t.id === input.template);
			const fromTemplate = template
				? template.presets.map((p) => all.find((b) => b.preset === p)?.id).filter((id): id is string => Boolean(id))
				: [];
			const members = memberIdsFrom(input.members, all);
			const g: Group = {
				id: newId(),
				name: text(input.name, 40) || template?.name || "新群组",
				topic: text(input.topic, 200) || template?.topic || "",
				members: members.length ? members : fromTemplate,
				mode: input.mode === undefined && template ? template.mode : mode(input.mode),
				access: access(template?.access),
				maxHops: DEFAULT_MAX_HOPS,
				sessions: {},
				cursor: {},
				createdAt: now(),
				updatedAt: now(),
			};
			mkdirSync(roomDir(g.id), { recursive: true });
			await groupStore.update((c) => ({ list: [g, ...c.list] }));
			return g;
		},
		async updateGroup(id, fn) {
			let out: Group | undefined;
			await groupStore.update((c) => ({
				list: c.list.map((g) => {
					if (g.id !== id) return g;
					out = { ...fn(g), id: g.id, updatedAt: now() };
					return out;
				}),
			}));
			return out;
		},
		async removeGroup(id) {
			const before = (await groupStore.read()).list.length;
			const after = await groupStore.update((c) => ({ list: c.list.filter((g) => g.id !== id) }));
			const f = files(id);
			await (logs.get(id) ?? Promise.resolve(undefined)).then((l) => l?.chain).catch(() => undefined);
			logs.delete(id);
			for (const file of Object.values(f)) await rm(file, { force: true });
			return after.list.length < before;
		},
		async messages(id) {
			return (await log(id)).list;
		},
		async allMessages(id) {
			const l = await log(id);
			await l.chain;
			const archived = parseLines(await readIf(files(id).archive));
			return [...archived, ...l.list];
		},
		async append(id, msg) {
			const added = await exclusive(id, async (l) => {
				const f = files(id);
				const seq = l.last + 1;
				const text = msg.text.length > MAX_TEXT * 4 ? msg.text.slice(0, MAX_TEXT * 4) + TRUNCATED : msg.text;
				const m: GroupMessage = { ...msg, text, id: newId(), seq, at: now() };
				await appendFile(f.active, toLines([m]));
				l.last = seq;
				l.list = [...l.list, m];
				// Past the limit: the older half moves to the archive file; the recent file is rewritten once per ~half a limit of messages.
				if (l.list.length > MAX_MESSAGES) {
					const cut = l.list.length - Math.floor(MAX_MESSAGES / 2);
					await appendFile(f.archive, toLines(l.list.slice(0, cut)));
					l.list = l.list.slice(cut);
					await writeFile(f.active, toLines(l.list));
				}
				return m;
			});
			// The message is already saved; failing to bump the group's timestamp must not lose the reply.
			await groupStore
				.update((c) => ({
					list: c.list.map((g) => (g.id === id ? { ...g, updatedAt: now(), ...(g.kind === "direct" && !g.title && added.from.kind === "user" ? { title: titleOf(added.text) } : {}) } : g)),
				}))
				.catch(() => undefined);
			return added;
		},
		async removeMessage(id, seq) {
			return exclusive(id, async (l) => {
				if (!l.list.some((m) => m.seq === seq)) return false;
				l.list = l.list.filter((m) => m.seq !== seq);
				await writeFile(files(id).active, toLines(l.list));
				return true;
			});
		},
		async clearMessages(id) {
			// The sequence keeps counting so cursors stay meaningful; the bots also start new sessions (see clear in index.ts).
			await exclusive(id, async (l) => {
				const f = files(id);
				await writeFile(f.meta, JSON.stringify({ last: l.last }));
				await writeFile(f.active, "");
				await rm(f.archive, { force: true });
				l.list = [];
			});
		},
	};
}

/** Members kept in order, unknown and duplicate ids dropped. */
export function memberIdsFrom(value: unknown, known: readonly Bot[]): string[] {
	if (!Array.isArray(value)) return [];
	const ids = value.map(String).filter((id) => known.some((b) => b.id === id));
	return ids.filter((id, i) => ids.indexOf(id) === i);
}
