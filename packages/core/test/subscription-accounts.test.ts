import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Credential } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountIdentity, MultiAccountStorage } from "../src/agent/pi/subscription-accounts.ts";
import { isQuotaExhaustedError } from "../src/agent/pi/subscription-quota.ts";

/** An OAuth token whose JWT payload carries the given claims (PI only ever looks at the payload). */
function token(claims: Record<string, unknown>): string {
	const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
	return `header.${payload}.signature`;
}

function oauth(email: string, refresh = `r-${email}`): Credential {
	return { type: "oauth", access: token({ email, plan: "max" }), refresh, expires: Date.now() + 3_600_000 };
}

let dir: string;
let authPath: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "bambao-accounts-"));
	authPath = join(dir, "auth.json");
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

const readAuth = async (): Promise<Record<string, Credential>> => JSON.parse(await readFile(authPath, "utf8")) as Record<string, Credential>;

describe("MultiAccountStorage", () => {
	// Anthropic's tokens carry no identity, and every refresh hands out a new refresh token.
	const opaque = (refresh: string, expires = Date.now() + 3_600_000): Credential => ({ type: "oauth", access: `sk-${refresh}`, refresh, expires });

	it("a refreshed token that names nobody stays the same account", async () => {
		await writeFile(authPath, JSON.stringify({ anthropic: opaque("r1") }));
		const store = new MultiAccountStorage({ authPath });
		await store.modify("anthropic", async () => opaque("r2"));
		await store.modify("anthropic", async () => opaque("r3"));
		expect(await store.accounts("anthropic")).toHaveLength(1);
	});

	it("a token refreshed outside Bambao after it ran out stays the same account", async () => {
		await writeFile(authPath, JSON.stringify({ anthropic: opaque("r1", Date.now() - 1000) }));
		const store = new MultiAccountStorage({ authPath });
		await store.accounts("anthropic");
		await writeFile(authPath, JSON.stringify({ anthropic: opaque("r2") }));
		expect(await store.accounts("anthropic")).toHaveLength(1);
	});

	it("another sign-in of such a vendor is still a second account", async () => {
		await writeFile(authPath, JSON.stringify({ anthropic: opaque("r1") }));
		const store = new MultiAccountStorage({ authPath });
		await store.accounts("anthropic");
		await store.prepareExtra("anthropic");
		await store.modify("anthropic", async () => opaque("other"));
		expect(await store.accounts("anthropic")).toHaveLength(2);
	});

	it("adopts the credential already in auth.json as the current account", async () => {
		await writeFile(authPath, JSON.stringify({ anthropic: oauth("work@x.com") }));
		const store = new MultiAccountStorage({ authPath });
		const accounts = await store.accounts("anthropic");
		expect(accounts).toHaveLength(1);
		expect(accounts[0]).toMatchObject({ name: "work@x.com", current: true });
	});

	it("a sign-in through prepareExtra is added beside the account in use, not replacing it", async () => {
		await writeFile(authPath, JSON.stringify({ anthropic: oauth("work@x.com") }));
		const store = new MultiAccountStorage({ authPath });
		await store.accounts("anthropic"); // loads the list, adopting the current one

		await store.prepareExtra("anthropic");
		// The sign-in PI runs next lands in auth.json; the old account is kept in Bambao's file.
		const personal = oauth("me@x.com");
		await writeFile(authPath, JSON.stringify({ anthropic: personal }));
		await store.modify("anthropic", async () => personal);

		const accounts = await store.accounts("anthropic");
		expect(accounts.map((a) => a.name).sort()).toEqual(["me@x.com", "work@x.com"]);
		expect(accounts.filter((a) => a.current)).toHaveLength(1);
	});

	it("switching puts the chosen account into auth.json and keeps the outgoing one's latest token", async () => {
		await writeFile(authPath, JSON.stringify({ anthropic: oauth("work@x.com") }));
		const store = new MultiAccountStorage({ authPath });
		const [work] = await store.accounts("anthropic");
		await store.prepareExtra("anthropic");
		const personal = oauth("me@x.com");
		await writeFile(authPath, JSON.stringify({ anthropic: personal }));
		await store.modify("anthropic", async () => personal);

		// PI refreshes the personal token meanwhile; the switch must keep that, not the stale copy.
		const refreshed = oauth("me@x.com", "r-me-refreshed");
		await writeFile(authPath, JSON.stringify({ anthropic: refreshed }));
		await store.switchTo("anthropic", work!.id);

		expect((await readAuth()).anthropic).toMatchObject({ refresh: "r-work@x.com" });
		const accounts = await store.accounts("anthropic");
		expect(accounts.find((a) => a.current)?.name).toBe("work@x.com");
		expect(accounts.find((a) => !a.current)?.name).toBe("me@x.com");
	});

	it("removing the current account makes another current; removing the last signs the vendor out", async () => {
		await writeFile(authPath, JSON.stringify({ anthropic: oauth("work@x.com") }));
		const store = new MultiAccountStorage({ authPath });
		const [work] = await store.accounts("anthropic");
		await store.prepareExtra("anthropic");
		const personal = oauth("me@x.com");
		await writeFile(authPath, JSON.stringify({ anthropic: personal }));
		await store.modify("anthropic", async () => personal);

		const me = (await store.accounts("anthropic")).find((a) => a.current)!;
		await store.remove("anthropic", me.id);
		expect((await store.accounts("anthropic")).map((a) => a.name)).toEqual(["work@x.com"]);
		expect((await readAuth()).anthropic).toMatchObject({ refresh: "r-work@x.com" });

		await store.remove("anthropic", work!.id);
		expect(await store.accounts("anthropic")).toEqual([]);
		expect((await readAuth()).anthropic).toBeUndefined();
	});

	it("signing in to the same account twice updates its entry instead of adding a copy", async () => {
		await writeFile(authPath, JSON.stringify({ anthropic: oauth("work@x.com") }));
		const store = new MultiAccountStorage({ authPath });
		await store.accounts("anthropic");
		await store.prepareExtra("anthropic");
		const again = oauth("work@x.com", "r-new");
		await writeFile(authPath, JSON.stringify({ anthropic: again }));
		await store.modify("anthropic", async () => again);
		expect(await store.accounts("anthropic")).toHaveLength(1);
	});

	it("keeps the other providers in auth.json untouched", async () => {
		await writeFile(authPath, JSON.stringify({ anthropic: oauth("work@x.com"), openrouter: { type: "api_key", key: "sk-1" } }));
		const store = new MultiAccountStorage({ authPath });
		await store.accounts("anthropic");
		await store.switchTo("anthropic", (await store.accounts("anthropic"))[0]!.id);
		expect((await readAuth()).openrouter).toEqual({ type: "api_key", key: "sk-1" });
	});

	it("gives two accounts of the same vendor the same identity only when they really are one", () => {
		expect(accountIdentity("anthropic", oauth("a@x.com"))).toBe("oauth:a@x.com");
		expect(accountIdentity("anthropic", oauth("a@x.com"))).toBe(accountIdentity("anthropic", oauth("a@x.com")));
		expect(accountIdentity("anthropic", oauth("b@x.com"))).not.toBe(accountIdentity("anthropic", oauth("a@x.com")));
		// No email in the token: the refresh token is what tells them apart.
		const opaque = (refresh: string): Credential => ({ type: "oauth", access: "not-a-jwt", refresh, expires: 0 });
		expect(accountIdentity("xai", opaque("r1"))).not.toBe(accountIdentity("xai", opaque("r2")));
	});
});

describe("isQuotaExhaustedError", () => {
	it("recognises the vendors' spent-plan wording", () => {
		expect(isQuotaExhaustedError("Claude AI usage limit reached")).toBe(true);
		expect(isQuotaExhaustedError('{"error":{"type":"rate_limit_error","message":"Rate limit exceeded"}}')).toBe(true);
		expect(isQuotaExhaustedError("You have exceeded your current quota")).toBe(true);
		expect(isQuotaExhaustedError('{"error":{"code":"insufficient_quota"}}')).toBe(true);
	});

	it("leaves a plain throttle or an unrelated failure alone", () => {
		expect(isQuotaExhaustedError("429 status code (no body)")).toBe(false);
		expect(isQuotaExhaustedError("socket hang up")).toBe(false);
		expect(isQuotaExhaustedError(undefined)).toBe(false);
	});
});
