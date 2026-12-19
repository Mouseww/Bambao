import { describe, expect, it, vi } from "vitest";
import type { Bot, GroupMessage } from "../src/components/groups/api.ts";

vi.stubGlobal("window", globalThis);
vi.stubGlobal("addEventListener", () => undefined);
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
vi.stubGlobal("requestAnimationFrame", (fn: () => void) => setTimeout(fn, 0));
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
vi.stubGlobal("document", { querySelector: () => ({}), documentElement: { classList: { add: () => undefined, remove: () => undefined, toggle: () => undefined }, style: { setProperty: () => undefined }, dataset: {} }, addEventListener: () => undefined, visibilityState: "visible" });

const bot = (id: string): Bot => ({ id, name: id, intro: "", persona: "", createdAt: 0 });
const bots = [bot("a"), bot("b")];
const msg = (seq: number, from: GroupMessage["from"], extra: Partial<GroupMessage> = {}): GroupMessage => ({ id: `m${seq}`, seq, at: seq * 1000, from, text: `t${seq}`, ...extra });

const list: GroupMessage[] = [
	msg(1, { kind: "user" }),
	msg(2, { kind: "bot", botId: "a" }),
	msg(3, { kind: "user" }, { threadRoot: 2 }),
	msg(4, { kind: "bot", botId: "b" }, { threadRoot: 2 }),
	msg(5, { kind: "bot", botId: "a" }, { threadRoot: 2 }),
	msg(6, { kind: "system" }, { threadRoot: 2 }),
];

const { continues } = await import("../src/components/groups/MessageRow.tsx");
const { lastSpeaker, mainStream, threadInfos, threadMessages } = await import("../src/components/groups/thread-utils.ts");
const { toolKey } = await import("../src/components/groups/words.ts");

describe("group thread helpers", () => {
	it("keeps replies out of the main stream and collects them per thread", () => {
		expect(mainStream(list).map((m) => m.seq)).toEqual([1, 2]);
		expect(threadMessages(list, 2).map((m) => m.seq)).toEqual([2, 3, 4, 5, 6]);
	});

	it("counts replies and lists the members who spoke once each", () => {
		const info = threadInfos(list, bots).get(2);
		expect(info?.count).toBe(4);
		expect(info?.participants.map((b) => b.id)).toEqual(["b", "a"]);
		expect(threadInfos(list, bots).has(1)).toBe(false);
	});

	it("finds the member who spoke last, skipping system lines", () => {
		expect(lastSpeaker(threadMessages(list, 2), bots)?.id).toBe("a");
		expect(lastSpeaker([msg(1, { kind: "user" })], bots)).toBeUndefined();
	});

	it("merges a member's quick follow-ups, but not across members, threads or long gaps", () => {
		const a = msg(1, { kind: "bot", botId: "a" });
		expect(continues(msg(2, { kind: "bot", botId: "a" }), a)).toBe(true);
		expect(continues(msg(2, { kind: "bot", botId: "b" }), a)).toBe(false);
		expect(continues({ ...msg(2, { kind: "bot", botId: "a" }), at: a.at + 10 * 60_000 }, a)).toBe(false);
		expect(continues(msg(2, { kind: "bot", botId: "a" }, { threadRoot: 1 }), a)).toBe(false);
		expect(continues(msg(2, { kind: "bot", botId: "a" }), undefined)).toBe(false);
	});

	it("maps an unknown tool to the generic phrase", () => {
		expect(toolKey("some_unheard_of_tool")).toBe("other");
	});
});
