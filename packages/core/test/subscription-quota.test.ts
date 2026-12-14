import { describe, expect, it } from "vitest";
import { readQuota } from "../src/agent/pi/subscription-quota.ts";

const json = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
const source = (apiKey?: string) => ({ getAuth: async () => (apiKey ? { auth: { apiKey } } : undefined) });

describe("readQuota", () => {
	it("reads Claude windows", async () => {
		const q = await readQuota(source("tok"), "anthropic", json({ five_hour: { utilization: 42.4, resets_at: "2030-01-01T00:00:00Z" }, seven_day: { utilization: 10 } }));
		expect(q.windows.map((w) => [w.id, w.usedPercent])).toEqual([["five_hour", 42.4], ["seven_day", 10]]);
		expect(q.windows[0]?.resetsAt).toBe("2030-01-01T00:00:00.000Z");
	});
	it("reads Codex windows and plan", async () => {
		const q = await readQuota(source("a.b.c"), "openai-codex", json({ plan_type: "plus", rate_limit: { primary_window: { used_percent: 5, limit_window_seconds: 18000 }, secondary_window: { used_percent: 60, limit_window_seconds: 604800 } } }));
		expect(q.plan).toBe("plus");
		expect(q.windows.map((w) => w.label)).toEqual(["5 小时", "每周"]);
	});
	it("reports unsupported vendors, missing sign-in and HTTP errors without throwing", async () => {
		expect((await readQuota(source("t"), "xai")).supported).toBe(false);
		expect((await readQuota(source(), "anthropic")).error).toBeTruthy();
		expect((await readQuota(source("t"), "anthropic", json({}, 401))).error).toContain("401");
	});
});
