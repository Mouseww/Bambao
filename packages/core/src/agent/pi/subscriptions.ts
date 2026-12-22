// Subscription sign-ins (Claude Pro/Max, ChatGPT, Codex, Copilot, SuperGrok, Kimi Code...): the vendor's own OAuth
// flow, run by PI's ModelRuntime. The credential lands in PI's auth.json, which is what makes the vendor's models
// available, so a sign-in here also works in the PI TUI and the other way round.
//
// A flow runs on the server; the UI polls its state. Whatever the vendor's flow wants from the user (open a page,
// type a device code, paste the code or address the page ends on, pick an option) is kept on the flow as state,
// and answers come back through `answer`.
import { randomUUID } from "node:crypto";
import { AppError, type SubscriptionAccount, type SubscriptionInfo, type SubscriptionLoginState, type SubscriptionPrompt } from "@bambao/protocol";

/** The parts of PI's AuthPrompt / AuthEvent a sign-in flow uses. Kept structural so tests need no PI. */
export type AuthPromptLike = { signal?: AbortSignal } & (
	| { type: "text" | "secret" | "manual_code"; message: string; placeholder?: string }
	| { type: "select"; message: string; options: readonly { id: string; label: string; description?: string }[] }
);

export type AuthEventLike =
	| { type: "info"; message: string; links?: readonly { url: string; label?: string }[] }
	| { type: "auth_url"; url: string; instructions?: string }
	| { type: "device_code"; userCode: string; verificationUri: string; intervalSeconds?: number; expiresInSeconds?: number }
	| { type: "progress"; message: string };

export interface AuthInteractionLike {
	signal?: AbortSignal;
	prompt(prompt: AuthPromptLike): Promise<string>;
	notify(event: AuthEventLike): void;
}

interface ProviderLike {
	id: string;
	name: string;
	auth?: { oauth?: { name: string; loginLabel?: string; isSubscription?: boolean } };
}

/** The slice of PI's ModelRuntime the sign-ins use. */
export interface OAuthRuntime {
	getProviders(): readonly ProviderLike[];
	getModels(providerId: string): readonly unknown[];
	isUsingOAuth(providerId: string): boolean;
	hasConfiguredAuth(providerId: string): boolean;
	login(providerId: string, type: "oauth", interaction: AuthInteractionLike, options?: { getDeviceId?: () => string }): Promise<unknown>;
	logout(providerId: string): Promise<void>;
	/** Re-reads a provider's model list (dynamic providers list what the account has). */
	refresh?(options: { providers: readonly string[] }): Promise<unknown>;
}

export interface SubscriptionLoginsOptions {
	runtime: OAuthRuntime;
	/** This installation's stable id; some vendors (OpenAI) register the app under it. */
	deviceId?: () => string;
	/** Called after a sign-in finishes or a sign-out, so model lists can refresh. */
	onChange?: () => void;
	/** How long a flow waits for the user before it fails. */
	timeoutMs?: number;
	/** The extra accounts per vendor and switching between them; absent means one sign-in per vendor, as before. */
	accounts?: AccountSwitcher;
}

/** Several sign-ins per vendor: what the sign-ins and the automatic failover need of them. */
export interface AccountSwitcher {
	accounts(provider: string): Promise<SubscriptionAccount[]>;
	switchTo(provider: string, id: string): Promise<void>;
	/** Keeps the sign-in about to start apart from the current account, so it is added rather than replacing it. */
	prepareExtra?(provider: string): Promise<void>;
}

/** Vendors magpie signs in to come first, in its order; the rest follow by name. */
const PREFERRED_ORDER = ["anthropic", "openai-codex", "openai", "github-copilot", "google-gemini-cli", "google-antigravity", "xai", "kimi-coding"];
const DEFAULT_TIMEOUT_MS = 10 * 60_000;
/** A finished flow stays readable this long, for a UI that polls a little late. */
const KEEP_FINISHED_MS = 10 * 60_000;

interface PendingPrompt {
	id: string;
	prompt: SubscriptionPrompt;
	resolve: (value: string) => void;
	reject: (err: Error) => void;
}

interface Flow {
	state: SubscriptionLoginState;
	abort: AbortController;
	pending?: PendingPrompt;
	finishedAt?: number;
	timer?: ReturnType<typeof setTimeout>;
	/** Puts the account in use back once an "another account" sign-in is over. */
	restore?: () => Promise<void>;
	restored?: Promise<void>;
}

function toPrompt(p: AuthPromptLike): SubscriptionPrompt {
	if (p.type === "select") return { kind: "select", message: p.message, options: p.options.map((o) => ({ ...o })) };
	const kind = p.type === "manual_code" ? "code" : p.type;
	return { kind, message: p.message, ...(p.placeholder ? { placeholder: p.placeholder } : {}) };
}

function rank(id: string): number {
	const i = PREFERRED_ORDER.indexOf(id);
	return i === -1 ? PREFERRED_ORDER.length : i;
}

function errorText(err: unknown): string {
	const text = err instanceof Error ? err.message : String(err);
	// OpenAI refuses requests by the network's apparent location; say what Bambao can and cannot change about that.
	if (/unsupported_country_region_territory/.test(text)) {
		return `${text}\n\nOpenAI 根据网络出口所在地区拒绝了这次请求。Bambao 的对外请求会使用 HTTPS_PROXY 环境变量或 Windows 系统代理；请确认代理已开启、出口地区受支持，并重启 Bambao 后重试。`;
	}
	return text;
}

export class SubscriptionLogins {
	private readonly runtime: OAuthRuntime;
	private readonly deviceId?: () => string;
	private readonly onChange?: () => void;
	private readonly timeoutMs: number;
	private readonly switcher?: AccountSwitcher;
	private readonly flows = new Map<string, Flow>();

	constructor(options: SubscriptionLoginsOptions) {
		this.runtime = options.runtime;
		this.deviceId = options.deviceId;
		this.onChange = options.onChange;
		this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		this.switcher = options.accounts;
	}

	/** The sign-ins of one vendor, current one marked. Empty without the account store. */
	accounts(provider: string): Promise<SubscriptionAccount[]> {
		return this.switcher ? this.switcher.accounts(provider) : Promise.resolve([]);
	}

	/** Makes another sign-in of the vendor current. */
	async switchTo(provider: string, id: string): Promise<void> {
		if (!this.switcher) throw new AppError("notSupported");
		await this.switcher.switchTo(provider, id);
	}

	/**
	 * Signs in to another account of a vendor that already has one. The current credential is put away first, so the
	 * new sign-in lands in auth.json as a new entry, and it comes back however the sign-in ends.
	 */
	async startAnother(provider: string): Promise<SubscriptionLoginState> {
		// An older sign-in of this vendor gives the account back before this one puts it away again.
		await this.cancelWaiting(provider);
		const switcher = this.switcher;
		const current = (await switcher?.accounts(provider))?.find((a) => a.current);
		await switcher?.prepareExtra?.(provider);
		return this.start(provider, switcher && current ? () => switcher.switchTo(provider, current.id) : undefined);
	}

	/** Resolves once a sign-in that is over has put the account in use back. */
	async settled(id: string): Promise<void> {
		const flow = this.flows.get(id);
		if (flow && flow.state.status !== "waiting") await flow.restored;
	}

	private restore(flow: Flow): Promise<void> {
		flow.restored ??= flow.restore?.().catch(() => undefined) ?? Promise.resolve();
		return flow.restored;
	}

	private async cancelWaiting(provider: string): Promise<void> {
		for (const flow of this.flows.values()) {
			if (flow.state.provider !== provider || flow.state.status !== "waiting") continue;
			this.finish(flow, { status: "canceled" });
			await this.restore(flow);
		}
	}

	/**
	 * Moves off an account whose allowance ran out, to the next sign-in of the same vendor that still has room. Returns
	 * the provider's new current account, or undefined when there is nowhere to go. Used when a turn fails on a spent plan.
	 */
	async failover(provider: string, spent: (account: SubscriptionAccount) => Promise<boolean>): Promise<SubscriptionAccount | undefined> {
		if (!this.switcher) return undefined;
		const all = await this.switcher.accounts(provider);
		const current = all.find((a) => a.current);
		if (!current) return undefined;
		for (const account of all) {
			if (account.id === current.id) continue;
			if (await spent(account)) continue;
			await this.switcher.switchTo(provider, account.id);
			return account;
		}
		return undefined;
	}

	list(): SubscriptionInfo[] {
		return this.runtime
			.getProviders()
			.filter((p) => p.auth?.oauth)
			.map((p): SubscriptionInfo => {
				const oauth = p.auth?.oauth as NonNullable<NonNullable<ProviderLike["auth"]>["oauth"]>;
				const signedIn = this.runtime.isUsingOAuth(p.id);
				return {
					id: p.id,
					name: oauth.name || p.name,
					...(oauth.loginLabel ? { loginLabel: oauth.loginLabel } : {}),
					subscription: oauth.isSubscription === true,
					signedIn,
					otherAuth: !signedIn && this.runtime.hasConfiguredAuth(p.id),
					models: this.runtime.getModels(p.id).length,
				};
			})
			.sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
	}

	start(provider: string, restore?: () => Promise<void>): SubscriptionLoginState {
		if (!this.runtime.getProviders().some((p) => p.id === provider && p.auth?.oauth)) throw new AppError("notFound", { what: provider });
		this.prune();
		// One sign-in per vendor: a newer one replaces the older.
		for (const flow of this.flows.values()) if (flow.state.provider === provider && flow.state.status === "waiting") this.finish(flow, { status: "canceled" });

		const flow: Flow = { state: { id: randomUUID(), provider, status: "waiting" }, abort: new AbortController(), ...(restore ? { restore } : {}) };
		this.flows.set(flow.state.id, flow);
		flow.timer = setTimeout(() => this.finish(flow, { status: "failed", error: "The sign-in timed out; start it again." }), this.timeoutMs);
		flow.timer.unref?.();

		const interaction: AuthInteractionLike = {
			signal: flow.abort.signal,
			prompt: (p) => this.ask(flow, p),
			notify: (e) => this.note(flow, e),
		};
		const options = this.deviceId ? { getDeviceId: this.deviceId } : undefined;
		this.runtime.login(provider, "oauth", interaction, options).then(
			async () => {
				// A provider that lists the account's own models reads them now, before the pickers refresh.
				await this.runtime.refresh?.({ providers: [provider] }).catch(() => undefined);
				// Back before "done" is reported, so the list the UI reads next already shows the account in use.
				if (flow.state.status === "waiting") await this.restore(flow);
				if (this.finish(flow, { status: "done" })) this.onChange?.();
			},
			(err: unknown) => this.finish(flow, flow.abort.signal.aborted ? { status: "canceled" } : { status: "failed", error: errorText(err) }),
		);
		return this.snapshot(flow);
	}

	status(id: string): SubscriptionLoginState {
		return this.snapshot(this.need(id));
	}

	answer(id: string, promptId: string, value: string): SubscriptionLoginState {
		const flow = this.need(id);
		const pending = flow.pending;
		// A stale answer (the prompt was already answered or withdrawn) is ignored rather than misapplied.
		if (pending && pending.id === promptId) {
			flow.pending = undefined;
			flow.state = { ...flow.state, prompt: undefined };
			pending.resolve(value);
		}
		return this.snapshot(flow);
	}

	cancel(id: string): SubscriptionLoginState {
		const flow = this.need(id);
		this.finish(flow, { status: "canceled" });
		return this.snapshot(flow);
	}

	async logout(provider: string): Promise<void> {
		await this.cancelWaiting(provider);
		await this.runtime.logout(provider);
		this.onChange?.();
	}

	/** Cancels every running flow, e.g. when the host shuts down. */
	dispose(): void {
		for (const flow of this.flows.values()) this.finish(flow, { status: "canceled" });
		this.flows.clear();
	}

	private need(id: string): Flow {
		const flow = this.flows.get(id);
		if (!flow) throw new AppError("notFound", { what: id });
		return flow;
	}

	private snapshot(flow: Flow): SubscriptionLoginState {
		return structuredClone(flow.state);
	}

	private ask(flow: Flow, p: AuthPromptLike): Promise<string> {
		if (flow.state.status !== "waiting") return Promise.reject(new Error("The sign-in is over."));
		// A flow asks one thing at a time; a new question withdraws the old one.
		flow.pending?.reject(new Error("Superseded by a newer prompt."));
		return new Promise<string>((resolve, reject) => {
			const pending: PendingPrompt = { id: randomUUID(), prompt: toPrompt(p), resolve, reject };
			flow.pending = pending;
			flow.state = { ...flow.state, prompt: { ...pending.prompt, id: pending.id } };
			// The vendor's flow withdraws a prompt when the browser came back on its own (callback beat the paste).
			p.signal?.addEventListener(
				"abort",
				() => {
					if (flow.pending !== pending) return;
					flow.pending = undefined;
					flow.state = { ...flow.state, prompt: undefined };
					reject(new Error("Prompt withdrawn."));
				},
				{ once: true },
			);
		});
	}

	private note(flow: Flow, e: AuthEventLike): void {
		if (flow.state.status !== "waiting") return;
		switch (e.type) {
			case "auth_url":
				flow.state = { ...flow.state, url: e.url, ...(e.instructions ? { instructions: e.instructions } : {}) };
				return;
			case "device_code":
				flow.state = {
					...flow.state,
					url: e.verificationUri,
					deviceCode: { userCode: e.userCode, verificationUri: e.verificationUri, ...(e.expiresInSeconds ? { expiresAt: Date.now() + e.expiresInSeconds * 1000 } : {}) },
				};
				return;
			case "info":
				flow.state = { ...flow.state, message: e.message, ...(e.links?.length ? { links: e.links.map((l) => ({ ...l })) } : {}) };
				return;
			case "progress":
				flow.state = { ...flow.state, message: e.message };
				return;
		}
	}

	/** Ends a flow once; returns whether this call was the one that ended it. */
	private finish(flow: Flow, end: { status: Exclude<SubscriptionLoginState["status"], "waiting">; error?: string }): boolean {
		if (flow.state.status !== "waiting") return false;
		if (flow.timer) clearTimeout(flow.timer);
		const pending = flow.pending;
		flow.pending = undefined;
		flow.state = { ...flow.state, status: end.status, prompt: undefined, ...(end.error ? { error: end.error } : {}) };
		flow.finishedAt = Date.now();
		if (end.status !== "done") flow.abort.abort();
		pending?.reject(new Error("The sign-in is over."));
		void this.restore(flow);
		return true;
	}

	private prune(): void {
		const now = Date.now();
		for (const [id, flow] of this.flows) if (flow.finishedAt && now - flow.finishedAt > KEEP_FINISHED_MS) this.flows.delete(id);
	}
}
