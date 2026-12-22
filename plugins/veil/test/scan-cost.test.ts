import { describe, expect, it } from "vitest";
import { looksLikeBase64Blob } from "../src/engine/binary.ts";
import { builtinRules, DEFAULT_ALLOWLIST, RuleSet } from "../src/engine/rules.ts";

/** The character-by-character form this check had; the faster one must agree with it everywhere. */
function reference(text: string): boolean {
	const t = text.trim();
	if (t.length < 32) return false;
	let alnum = 0;
	for (const ch of t) {
		if (/[A-Za-z0-9+/=_-]/.test(ch)) alnum++;
		else if (!/\s/.test(ch)) return false;
	}
	return alnum >= 32;
}

describe("looksLikeBase64Blob", () => {
	it("agrees with the per-character check on mixed input", () => {
		const pool = ["a", "Z", "0", "+", "/", "=", "_", "-", " ", "\n", "\t", "\u00a0", "\u3000", "!", ".", "{", "中", "😀"];
		let seed = 7;
		const next = (n: number): number => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return Math.floor((seed / 2147483648) * n);
		};
		for (let round = 0; round < 3000; round++) {
			// Mostly alphabet characters, so that both answers come up often.
			const text = Array.from({ length: 20 + next(60) }, () => (next(12) ? pool[next(8)] : pool[next(pool.length)])).join("");
			expect(looksLikeBase64Blob(text), JSON.stringify(text)).toBe(reference(text));
		}
	});
});

describe("RuleSet scan cache", () => {
	const rules = (): RuleSet => new RuleSet({ rules: builtinRules(), allowlist: DEFAULT_ALLOWLIST });
	const long = (n: number): string => `host 10.1.2.${n} ${"plain words ".repeat(40)}`;

	it("scans a repeated long string once and returns the same hits", () => {
		const set = rules();
		const first = set.findHits(long(3));
		expect(first.map((h) => h.plaintext)).toEqual(["10.1.2.3"]);
		expect(set.findHits(long(3))).toBe(first);
	});

	it("keeps different strings apart and does not share between rule sets", () => {
		const set = rules();
		const first = set.findHits(long(3));
		expect(set.findHits(long(4)).map((h) => h.plaintext)).toEqual(["10.1.2.4"]);
		expect(rules().findHits(long(3))).not.toBe(first);
	});

	it("forgets the oldest strings once the budget is full", () => {
		const set = new RuleSet({ rules: builtinRules(), allowlist: DEFAULT_ALLOWLIST, cacheChars: 1200 });
		const first = set.findHits(long(1));
		set.findHits(long(2));
		set.findHits(long(3));
		expect(set.findHits(long(1))).not.toBe(first);
		expect(set.findHits(long(1))).toEqual(first);
	});
});
