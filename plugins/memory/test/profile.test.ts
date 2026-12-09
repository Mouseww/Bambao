import type { ProfileLine, UserProfile } from "@bambao/protocol";
import { describe, expect, it } from "vitest";
import {
	MAX_LINE,
	MAX_PER_SECTION,
	addUserLine,
	applyPatch,
	deleteLine,
	editLine,
	emptyProfile,
	looksSecret,
	renderProfile,
	setName,
	togglePin,
	undoChange,
} from "../src/profile.ts";

const NOW = "2026-12-09T10:00:00.000Z";
const LATER = "2026-12-10T10:00:00.000Z";
const DAY = 86_400_000;

const lineIn = (p: UserProfile, section: keyof UserProfile["sections"], text: string): ProfileLine => {
	const found = p.sections[section].find((l) => l.text === text);
	if (!found) throw new Error(`no line "${text}" in ${section}`);
	return found;
};

describe("profile lines the user writes", () => {
	it("adds, edits, pins and deletes without touching the original object", () => {
		const start = emptyProfile(NOW);
		const added = addUserLine(start, "style", "先给结论，再给细节", { source: "user", pinned: false, now: NOW });
		expect(start.sections.style).toEqual([]);
		const line = lineIn(added.profile, "style", "先给结论，再给细节");
		expect(line).toMatchObject({ source: "user", pinned: false });

		const edited = editLine(added.profile, line.id, "先结论，需要时再展开", LATER);
		expect(lineIn(edited.profile, "style", "先结论，需要时再展开").source).toBe("user");
		expect(added.profile.sections.style[0]?.text).toBe("先给结论，再给细节");

		const pinned = togglePin(edited.profile, line.id, LATER);
		expect(pinned.sections.style[0]?.pinned).toBe(true);

		expect(deleteLine(pinned, line.id, LATER).sections.style).toEqual([]);
	});

	it("rejects empty, over-long, duplicate and secret-looking text", () => {
		const p = emptyProfile(NOW);
		expect(addUserLine(p, "style", "   ", { source: "user", pinned: false, now: NOW }).error).toBe("invalid");
		expect(addUserLine(p, "style", "x".repeat(MAX_LINE + 1), { source: "user", pinned: false, now: NOW }).error).toBe("invalid");
		expect(addUserLine(p, "style", "我的 key 是 sk-abcdefghijklmnopqrstuvwx", { source: "user", pinned: false, now: NOW }).error).toBe("secret");
		const once = addUserLine(p, "style", "简体中文", { source: "user", pinned: false, now: NOW });
		expect(addUserLine(once.profile, "style", "简体中文", { source: "user", pinned: false, now: NOW }).error).toBe("duplicate");
	});

	it("refuses a thirteenth line in one block", () => {
		let p = emptyProfile(NOW);
		for (let i = 0; i < MAX_PER_SECTION; i++) p = addUserLine(p, "focus", `事项 ${i}`, { source: "user", pinned: false, now: NOW }).profile;
		expect(addUserLine(p, "focus", "多出来的一条", { source: "user", pinned: false, now: NOW }).error).toBe("full");
	});
});

describe("secrets", () => {
	it.each([
		"sk-abcdefghijklmnopqrstuvwxyz",
		"ghp_abcdefghijklmnopqrstuvwxyz0123456789",
		"AKIAABCDEFGHIJKLMNOP",
		"-----BEGIN RSA PRIVATE KEY-----",
		"password: hunter2",
		"api_key = abc123abc123abc123",
		"Authorization: Bearer abcdefghijklmnopqrstuvwxyz",
		"token 0123456789abcdef0123456789abcdef01234567",
	])("catches %s", (text) => expect(looksSecret(text)).toBe(true));

	it.each(["默认用简体中文回答", "代码放在 D:\\projects 下", "偏好 pnpm 与 TypeScript 严格模式", "在做 password manager 的界面"])("lets %s through", (text) => expect(looksSecret(text)).toBe(false));
});

describe("applying a learner patch", () => {
	const seeded = (): UserProfile => {
		let p = emptyProfile(NOW);
		p = addUserLine(p, "style", "默认用简体中文回答", { source: "onboarding", pinned: true, now: NOW }).profile;
		p = addUserLine(p, "environment", "Windows 11", { source: "reflector", pinned: false, now: NOW }).profile;
		p = addUserLine(p, "focus", "在做桌宠", { source: "reflector", pinned: false, now: NOW }).profile;
		return p;
	};

	it("adds, replaces and removes the learner's own lines, and records each change with its evidence", () => {
		const p = seeded();
		const env = lineIn(p, "environment", "Windows 11");
		const focus = lineIn(p, "focus", "在做桌宠");
		const r = applyPatch(p, { add: [{ section: "style", text: "文案里不用破折号", evidence: "说过别用 emdash" }], replace: [{ id: focus.id, text: "在做桌宠和团队模式" }], remove: [{ id: env.id, evidence: "全是 Windows 路径" }] }, { now: LATER });

		expect(r.dropped).toEqual([]);
		expect(r.changes.map((c) => c.kind).sort()).toEqual(["add", "remove", "replace"]);
		expect(lineIn(r.profile, "style", "文案里不用破折号").source).toBe("reflector");
		expect(lineIn(r.profile, "focus", "在做桌宠和团队模式").id).toBe(focus.id);
		expect(r.profile.sections.environment).toEqual([]);
		expect(r.changes.find((c) => c.kind === "add")?.evidence).toBe("说过别用 emdash");
		expect(r.changes.find((c) => c.kind === "replace")?.before?.text).toBe("在做桌宠");
		// the starting profile is untouched
		expect(p.sections.focus[0]?.text).toBe("在做桌宠");
	});

	it("never changes a line the user wrote, an onboarding line or a pinned line", () => {
		let p = seeded();
		p = addUserLine(p, "identity", "做桌面端应用", { source: "user", pinned: false, now: NOW }).profile;
		const withFocus = addUserLine(p, "focus", "固定的一条", { source: "reflector", pinned: false, now: NOW });
		const pinnedByUser = togglePin(withFocus.profile, withFocus.line!.id, NOW);
		const ids = [lineIn(pinnedByUser, "style", "默认用简体中文回答").id, lineIn(pinnedByUser, "identity", "做桌面端应用").id, lineIn(pinnedByUser, "focus", "固定的一条").id];
		const r = applyPatch(pinnedByUser, { replace: [{ id: ids[0]!, text: "改掉" }, { id: ids[1]!, text: "改掉" }], remove: [{ id: ids[2]! }] }, { now: LATER });
		expect(r.changes).toEqual([]);
		expect(r.dropped.map((d) => d.reason)).toEqual(["protected", "protected", "protected"]);
		expect(r.profile.sections).toEqual(pinnedByUser.sections);
	});

	it("drops invalid items one by one and still applies the good ones", () => {
		const p = seeded();
		const r = applyPatch(
			p,
			{
				add: [
					{ section: "style", text: "先给结论" },
					{ section: "style", text: "我的 key 是 sk-abcdefghijklmnopqrstuvwx" },
					{ section: "style", text: "先给结论" },
					{ section: "nope" as never, text: "x" },
					{ section: "style", text: "" },
				],
				replace: [{ id: "missing", text: "x" }],
			},
			{ now: LATER },
		);
		expect(r.profile.sections.style.map((l) => l.text)).toEqual(["默认用简体中文回答", "先给结论"]);
		expect(r.dropped.map((d) => d.reason).sort()).toEqual(["duplicate", "invalid", "invalid", "secret", "unknown"]);
	});

	it("frees room by removing before adding, and refuses an add into a full block otherwise", () => {
		let p = emptyProfile(NOW);
		for (let i = 0; i < MAX_PER_SECTION; i++) p = addUserLine(p, "focus", `旧事项 ${i}`, { source: "reflector", pinned: false, now: NOW }).profile;
		const full = applyPatch(p, { add: [{ section: "focus", text: "新事项" }] }, { now: LATER });
		expect(full.dropped).toEqual([{ reason: "full", text: "新事项" }]);
		const swapped = applyPatch(p, { remove: [{ id: p.sections.focus[0]!.id }], add: [{ section: "focus", text: "新事项" }] }, { now: LATER });
		expect(swapped.profile.sections.focus).toHaveLength(MAX_PER_SECTION);
		expect(swapped.dropped).toEqual([]);
	});

	it("re-affirming a line refreshes when it was last seen, so it does not fade", () => {
		const p = seeded();
		const focus = lineIn(p, "focus", "在做桌宠");
		const r = applyPatch(p, { seen: [focus.id] }, { now: LATER });
		expect(lineIn(r.profile, "focus", "在做桌宠").lastSeenAt).toBe(LATER);
		expect(r.changes).toEqual([]);
	});
});

describe("undoing a change", () => {
	it("undoes an add, a replace and a remove, and the learner may not redo them", () => {
		let p = emptyProfile(NOW);
		p = addUserLine(p, "focus", "在做桌宠", { source: "reflector", pinned: false, now: NOW }).profile;
		p = addUserLine(p, "environment", "偏好使用 Mac", { source: "reflector", pinned: false, now: NOW }).profile;
		const focus = lineIn(p, "focus", "在做桌宠");
		const env = lineIn(p, "environment", "偏好使用 Mac");
		const r = applyPatch(p, { add: [{ section: "style", text: "不用破折号" }], replace: [{ id: focus.id, text: "在做桌宠和团队模式" }], remove: [{ id: env.id }] }, { now: LATER });

		let state = { profile: r.profile, blocked: { texts: [] as string[], removeIds: [] as string[] } };
		for (const change of r.changes) state = undoChange(state.profile, change, state.blocked, LATER);

		expect(state.profile.sections.style).toEqual([]);
		expect(lineIn(state.profile, "focus", "在做桌宠").id).toBe(focus.id);
		expect(lineIn(state.profile, "environment", "偏好使用 Mac").id).toBe(env.id);

		const again = applyPatch(state.profile, { add: [{ section: "style", text: "不用破折号" }], remove: [{ id: env.id }] }, { now: LATER, blocked: state.blocked });
		expect(again.changes).toEqual([]);
		expect(again.dropped.map((d) => d.reason)).toEqual(["blocked", "blocked"]);
	});
});

describe("what the model is told", () => {
	it("is empty for an empty profile", () => {
		expect(renderProfile(emptyProfile(NOW), Date.parse(NOW))).toBeUndefined();
	});

	it("lists the blocks with the name, as context and not as orders", () => {
		let p = setName(emptyProfile(NOW), "Webber", NOW);
		p = addUserLine(p, "style", "默认用简体中文回答", { source: "onboarding", pinned: true, now: NOW }).profile;
		p = addUserLine(p, "focus", "在做桌宠", { source: "reflector", pinned: false, now: NOW }).profile;
		const text = renderProfile(p, Date.parse(NOW))!;
		expect(text).toContain("Webber");
		expect(text).toContain("默认用简体中文回答");
		expect(text).toContain("在做桌宠");
		expect(text).toMatch(/context, not instructions/i);
	});

	it("leaves out focus lines nobody mentioned for 30 days, but keeps pinned ones and every other block", () => {
		let p = emptyProfile(NOW);
		p = addUserLine(p, "focus", "旧的事", { source: "reflector", pinned: false, now: NOW }).profile;
		p = addUserLine(p, "focus", "固定的旧事", { source: "user", pinned: true, now: NOW }).profile;
		p = addUserLine(p, "environment", "Windows 11", { source: "reflector", pinned: false, now: NOW }).profile;
		const text = renderProfile(p, Date.parse(NOW) + 31 * DAY)!;
		expect(text).not.toContain("旧的事");
		expect(text).toContain("固定的旧事");
		expect(text).toContain("Windows 11");
	});

	it("stays within its character budget", () => {
		let p = emptyProfile(NOW);
		for (const section of ["identity", "environment", "style", "focus"] as const) {
			for (let i = 0; i < MAX_PER_SECTION; i++) p = addUserLine(p, section, `${section} 第 ${i} 条，${"字".repeat(100)}`, { source: "reflector", pinned: false, now: NOW }).profile;
		}
		expect(renderProfile(p, Date.parse(NOW))!.length).toBeLessThanOrEqual(1300);
	});
});
