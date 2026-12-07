import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { createJsonStore } from "@bambao/plugin-sdk";
import { InputError, validId } from "./store.ts";
import { MAX_TEXT, type Bot, type BotRuntime } from "./types.ts";

/** Most proposals a group may have waiting for the user at once. */
export const MAX_PENDING = 3;

export type ProposalStatus = "pending" | "allowed" | "denied";

/** A member's request to add a new member to its group. Nothing exists until the user allows it. */
export interface Proposal {
	id: string;
	by: string;
	name: string;
	intro: string;
	persona: string;
	runtime?: BotRuntime;
	status: ProposalStatus;
	/** The member that was made, once allowed. */
	botId?: string;
	createdAt: number;
	decidedAt?: number;
}

const clip = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");

/** A proposal as a member wrote it, cleaned. Throws when it has no name or persona, or the name is taken. */
export function newProposal(input: Record<string, unknown>, by: string, bots: readonly Pick<Bot, "name">[], pending: number, id: string, now: number): Proposal {
	const name = clip(input.name, 24).replace(/[@\s]+/g, "");
	if (!name) throw new InputError("给新成员起个名字。");
	const persona = clip(input.persona, MAX_TEXT);
	if (!persona) throw new InputError("要写清新成员的人设（它该怎么做事）。");
	if (bots.some((b) => b.name.toLowerCase() === name.toLowerCase())) throw new InputError(`已经有叫「${name}」的成员了，直接 @ 他，或者换个名字。`);
	if (pending >= MAX_PENDING) throw new InputError(`已经有 ${MAX_PENDING} 个提议在等用户批准，先等他们处理。`);
	const runtime = input.runtime === "claude-code" || input.runtime === "codex" ? input.runtime : undefined;
	return { id, by, name, intro: clip(input.intro, 120), persona, ...(runtime ? { runtime } : {}), status: "pending", createdAt: now };
}

export interface ProposalsStore {
	list(groupId: string): Promise<Proposal[]>;
	get(groupId: string, id: string): Promise<Proposal | undefined>;
	add(groupId: string, p: Proposal): Promise<void>;
	save(groupId: string, p: Proposal): Promise<void>;
	removeGroup(groupId: string): Promise<void>;
	newId(): string;
}

/** One JSON file per group under `<dataDir>/proposals/`. */
export function createProposalsStore(dataDir: string): ProposalsStore {
	const dir = join(dataDir, "proposals");
	mkdirSync(dir, { recursive: true });
	const stores = new Map<string, ReturnType<typeof createJsonStore<{ list: Proposal[] }>>>();
	const of = (groupId: string) => {
		const key = validId(groupId);
		let s = stores.get(key);
		if (!s) {
			s = createJsonStore<{ list: Proposal[] }>(join(dir, `${key}.json`), () => ({ list: [] }));
			stores.set(key, s);
		}
		return s;
	};
	return {
		newId: () => randomUUID().slice(0, 8),
		async list(groupId) {
			return (await of(groupId).read()).list;
		},
		async get(groupId, id) {
			return (await of(groupId).read()).list.find((p) => p.id === id);
		},
		async add(groupId, p) {
			await of(groupId).update((c) => ({ list: [...c.list, p] }));
		},
		async save(groupId, p) {
			await of(groupId).update((c) => ({ list: c.list.map((x) => (x.id === p.id ? p : x)) }));
		},
		async removeGroup(groupId) {
			stores.delete(validId(groupId));
			await rm(join(dir, `${validId(groupId)}.json`), { force: true });
		},
	};
}
