import { describe, expect, it } from "vitest";
import { enableCodemode } from "../src/agent/pi/codemode.ts";

function settings(initial?: string[]) {
	let applied: { defaultTools?: string[] } | undefined;
	return { getDefaultTools: () => initial, applyOverrides: (o: { defaultTools?: string[] }) => void (applied = o), get applied() { return applied; } };
}

describe("enableCodemode", () => {
	it("adds codemode to the default tools", () => {
		const s = settings();
		enableCodemode(s as never);
		expect(s.applied).toEqual({ defaultTools: ["+codemode"] });
	});
	it("keeps what the user already selected", () => {
		const s = settings(["read", "bash"]);
		enableCodemode(s as never);
		expect(s.applied).toEqual({ defaultTools: ["read", "bash", "+codemode"] });
	});
	it("respects an explicit choice either way", () => {
		for (const pick of ["-codemode", "+codemode", "codemode"]) {
			const s = settings(["read", pick]);
			enableCodemode(s as never);
			expect(s.applied).toBeUndefined();
		}
	});
});
