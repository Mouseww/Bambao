import { describe, expect, it, vi } from "vitest";
import { type AuthInteractionLike, type OAuthRuntime, SubscriptionLogins } from "../src/agent/pi/subscriptions.ts";

/** A fake PI ModelRuntime whose `login` hands its interaction to the test to drive. */
function fakeRuntime() {
	const signedIn = new Set<string>();
	const apiKeys = new Set<string>(["openrouter"]);
	let current: { interaction: AuthInteractionLike; resolve: () => void; reject: (err: Error) => void; provider: string } | undefined;
	const runtime: OAuthRuntime & { logout: ReturnType<typeof vi.fn> } = {
		getProviders: () => [
			{ id: "openrouter", name: "OpenRouter", auth: { oauth: { name: "OpenRouter OAuth", loginLabel: "Sign in with OpenRouter" } } },
			{ id: "deepseek", name: "DeepSeek", auth: {} },
			{ id: "github-copilot", name: "GitHub Copilot", auth: { oauth: { name: "GitHub Copilot", isSubscription: true } } },
			{ id: "anthropic", name: "Anthropic", auth: { oauth: { name: "Anthropic (Claude Pro/Max)", isSubscription: true } } },
		],
		getModels: (id) => (id === "anthropic" ? [1, 2, 3] : [1]),
		isUsingOAuth: (id) => signedIn.has(id),
		hasConfiguredAuth: (id) => signedIn.has(id) || apiKeys.has(id),
		login: (provider, _type, interaction) =>
			new Promise<unknown>((resolve, reject) => {
				current = {
					interaction,
					provider,
					resolve: () => {
						signedIn.add(provider);
						resolve({});
					},
					reject,
				};
				interaction.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
			}),
		logout: vi.fn(async (id: string) => {
			signedIn.delete(id);
		}),
	};
	return { runtime, flow: () => current!, signedIn };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("SubscriptionLogins", () => {
	it("lists only OAuth providers, magpie's vendors first", () => {
		const { runtime } = fakeRuntime();
		const list = new SubscriptionLogins({ runtime }).list();
		expect(list.map((s) => s.id)).toEqual(["anthropic", "github-copilot", "openrouter"]);
		expect(list[0]).toMatchObject({ name: "Anthropic (Claude Pro/Max)", subscription: true, signedIn: false, otherAuth: false, models: 3 });
		expect(list[2]).toMatchObject({ loginLabel: "Sign in with OpenRouter", subscription: false, otherAuth: true });
	});

	it("exposes the browser page and a pasted-code prompt, and finishes when the code is answered", async () => {
		const { runtime, flow } = fakeRuntime();
		const onChange = vi.fn();
		const logins = new SubscriptionLogins({ runtime, onChange });
		const started = logins.start("anthropic");
		expect(started.status).toBe("waiting");

		flow().interaction.notify({ type: "auth_url", url: "https://claude.ai/oauth/authorize?x=1", instructions: "Sign in" });
		const answer = flow().interaction.prompt({ type: "manual_code", message: "Paste the code" });
		const s = logins.status(started.id);
		expect(s.url).toBe("https://claude.ai/oauth/authorize?x=1");
		expect(s.prompt).toMatchObject({ kind: "code", message: "Paste the code" });

		logins.answer(started.id, s.prompt!.id, "abc#state");
		await expect(answer).resolves.toBe("abc#state");
		expect(logins.status(started.id).prompt).toBeUndefined();

		flow().resolve();
		await tick();
		expect(logins.status(started.id).status).toBe("done");
		expect(onChange).toHaveBeenCalledOnce();
		expect(logins.list().find((x) => x.id === "anthropic")?.signedIn).toBe(true);
	});

	it("shows a device code", () => {
		const { runtime, flow } = fakeRuntime();
		const logins = new SubscriptionLogins({ runtime });
		const { id } = logins.start("github-copilot");
		flow().interaction.notify({ type: "device_code", userCode: "ABCD-1234", verificationUri: "https://github.com/login/device", expiresInSeconds: 900 });
		const s = logins.status(id);
		expect(s.deviceCode).toMatchObject({ userCode: "ABCD-1234", verificationUri: "https://github.com/login/device" });
		expect(s.url).toBe("https://github.com/login/device");
	});

	it("ignores a stale answer and drops a prompt the vendor withdrew", async () => {
		const { runtime, flow } = fakeRuntime();
		const logins = new SubscriptionLogins({ runtime });
		const { id } = logins.start("anthropic");
		const withdraw = new AbortController();
		const answer = flow().interaction.prompt({ type: "manual_code", message: "Paste", signal: withdraw.signal });
		logins.answer(id, "not-the-prompt", "x");
		expect(logins.status(id).prompt).toBeDefined();
		withdraw.abort();
		await expect(answer).rejects.toThrow();
		expect(logins.status(id).prompt).toBeUndefined();
	});

	it("cancels: aborts the vendor flow and reads as canceled", async () => {
		const { runtime, flow } = fakeRuntime();
		const onChange = vi.fn();
		const logins = new SubscriptionLogins({ runtime, onChange });
		const { id } = logins.start("anthropic");
		const answer = flow().interaction.prompt({ type: "text", message: "?" });
		expect(logins.cancel(id).status).toBe("canceled");
		expect(flow().interaction.signal?.aborted).toBe(true);
		await expect(answer).rejects.toThrow();
		await tick();
		expect(logins.status(id).status).toBe("canceled");
		expect(onChange).not.toHaveBeenCalled();
	});

	it("reports the vendor's error", async () => {
		const { runtime, flow } = fakeRuntime();
		const logins = new SubscriptionLogins({ runtime });
		const { id } = logins.start("anthropic");
		flow().reject(new Error("invalid_grant"));
		await tick();
		expect(logins.status(id)).toMatchObject({ status: "failed", error: "invalid_grant" });
	});

	it("a newer sign-in to the same vendor cancels the older", () => {
		const { runtime } = fakeRuntime();
		const logins = new SubscriptionLogins({ runtime });
		const first = logins.start("anthropic");
		const second = logins.start("anthropic");
		expect(logins.status(first.id).status).toBe("canceled");
		expect(logins.status(second.id).status).toBe("waiting");
	});

	it("times out", async () => {
		const { runtime } = fakeRuntime();
		const logins = new SubscriptionLogins({ runtime, timeoutMs: 5 });
		const { id } = logins.start("anthropic");
		await new Promise((r) => setTimeout(r, 20));
		expect(logins.status(id)).toMatchObject({ status: "failed" });
	});

	it("rejects vendors without OAuth and unknown flows", () => {
		const { runtime } = fakeRuntime();
		const logins = new SubscriptionLogins({ runtime });
		expect(() => logins.start("deepseek")).toThrow();
		expect(() => logins.status("nope")).toThrow();
	});

	it("logs out and notifies", async () => {
		const { runtime, flow, signedIn } = fakeRuntime();
		const onChange = vi.fn();
		const logins = new SubscriptionLogins({ runtime, onChange });
		logins.start("anthropic");
		flow().resolve();
		await tick();
		await logins.logout("anthropic");
		expect(runtime.logout).toHaveBeenCalledWith("anthropic");
		expect(signedIn.has("anthropic")).toBe(false);
		expect(onChange).toHaveBeenCalledTimes(2);
	});
});

describe("failover to another sign-in", () => {
	const account = (id: string, current: boolean) => ({ id, name: id, current });

	it("moves to the first other account that still has room", async () => {
		const { runtime } = fakeRuntime();
		const accounts = [account("work", true), account("full", false), account("personal", false)];
		const switchTo = vi.fn(async (_provider: string, id: string) => {
			for (const a of accounts) a.current = a.id === id;
		});
		const logins = new SubscriptionLogins({ runtime, accounts: { accounts: async () => accounts.map((a) => ({ ...a })), switchTo } });
		const moved = await logins.failover("anthropic", async (a) => a.id === "full");
		expect(moved?.id).toBe("personal");
		expect(switchTo).toHaveBeenCalledWith("anthropic", "personal");
	});

	it("stays put when every other account is spent too", async () => {
		const { runtime } = fakeRuntime();
		const accounts = [account("work", true), account("full", false)];
		const switchTo = vi.fn();
		const logins = new SubscriptionLogins({ runtime, accounts: { accounts: async () => accounts.map((a) => ({ ...a })), switchTo } });
		expect(await logins.failover("anthropic", async () => true)).toBeUndefined();
		expect(switchTo).not.toHaveBeenCalled();
	});

	it("does nothing without several accounts", async () => {
		const { runtime } = fakeRuntime();
		const logins = new SubscriptionLogins({ runtime });
		expect(await logins.failover("anthropic", async () => false)).toBeUndefined();
	});

	it("startAnother puts the current account away before the new sign-in", async () => {
		const { runtime } = fakeRuntime();
		const prepareExtra = vi.fn(async () => undefined);
		const logins = new SubscriptionLogins({ runtime, accounts: { accounts: async () => [], switchTo: vi.fn(), prepareExtra } });
		logins.startAnother("anthropic");
		await tick();
		expect(prepareExtra).toHaveBeenCalledWith("anthropic");
	});

	it.each(["done", "canceled", "failed"])("startAnother gives the account in use back when the sign-in is %s", async (end) => {
		const { runtime, flow } = fakeRuntime();
		const switchTo = vi.fn(async () => undefined);
		const logins = new SubscriptionLogins({ runtime, accounts: { accounts: async () => [account("work", true)], switchTo, prepareExtra: async () => undefined } });
		const started = await logins.startAnother("anthropic");
		if (end === "done") flow().resolve();
		else if (end === "failed") flow().reject(new Error("boom"));
		else logins.cancel(started.id);
		await tick();
		await logins.settled(started.id);
		expect(logins.status(started.id).status).toBe(end);
		expect(switchTo).toHaveBeenCalledTimes(1);
		expect(switchTo).toHaveBeenCalledWith("anthropic", "work");
	});
});
