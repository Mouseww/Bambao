import { describe, expect, it } from "vitest";
import type { Bot, GroupSummary } from "../src/components/groups/api.ts";
import { railOrder } from "../src/components/groups/rail-order.ts";
import { BOT_SHAPES, joinParts, sharedPersona } from "../src/components/groups/shapes.ts";
import { shapeOf } from "../src/components/groups/BotTile.tsx";

const bot = (id: string, name: string, extra: Partial<Bot> = {}): Bot => ({ id, name, intro: "", persona: "", createdAt: 0, ...extra });
const chat = (botId: string, updatedAt: number, running = false): GroupSummary =>
	({ id: `g-${botId}-${updatedAt}`, kind: "direct", name: botId, topic: "", members: [botId], mode: "host", access: "readonly", maxHops: 12, sessions: {}, createdAt: 0, updatedAt, last: null, running }) as GroupSummary;

describe("shapeOf", () => {
	it("uses the bot's own shape, else a stable one from its name", () => {
		expect(shapeOf({ name: "写手", shape: "star" })).toBe("star");
		const a = shapeOf({ name: "写手" });
		expect(shapeOf({ name: "写手" })).toBe(a);
		expect(BOT_SHAPES).toContain(a);
	});
});

describe("persona parts", () => {
	it("joins in order and shares everything except the current assignment", () => {
		const parts = { rules: "不编造", duty: "写文案", task: "这周主推咖啡机" };
		expect(joinParts(parts)).toBe("不编造\n\n写文案\n\n这周主推咖啡机");
		expect(sharedPersona({ persona: joinParts(parts), parts })).toBe("不编造\n\n写文案");
		expect(sharedPersona({ persona: "整段人设" })).toBe("整段人设");
	});
});

describe("railOrder", () => {
	const bots = [bot("a", "甲"), bot("b", "乙"), bot("c", "丙"), bot("d", "丁")];
	it("puts pinned bots first, then the most recently talked to", () => {
		const out = railOrder(bots, [chat("b", 5), chat("c", 9)], ["d"]);
		expect(out.map((b) => b.id)).toEqual(["d", "c", "b", "a"]);
	});
	it("keeps pin order and caps the list", () => {
		const many = Array.from({ length: 9 }, (_, i) => bot(`x${i}`, `n${i}`));
		expect(railOrder(many, [], ["x3", "x1"]).slice(0, 2).map((b) => b.id)).toEqual(["x3", "x1"]);
		expect(railOrder(many, [], [])).toHaveLength(6);
	});
});
