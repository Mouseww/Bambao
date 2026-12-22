// Several sign-ins to the same subscription vendor: Claude Pro/Max on a work account and a personal one, ChatGPT
// Plus and Pro, and so on. PI's auth.json holds one credential per provider, so this store keeps that one as the
// "current" account and the others in Bambao's own file; a switch swaps the two. Because PI refreshes and rewrites
// a credential through `modify`, a refreshed token only ever lands on the account it belongs to — the file on disk
// is always the current account's own copy.
//
// The store implements PI's `CredentialStore` and is handed to `ModelRuntime.create({ credentials })`, so nothing
// upstream needs to know about the extra accounts.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";
import type { SubscriptionAccount } from "@bambao/protocol";

/** One stored sign-in: PI's credential plus the bookkeeping Bambao adds. */
export interface StoredAccount {
	id: string;
	provider: string;
	/** The user's name for it (their email by default, or "账号 1" when the token says nothing). */
	name: string;
	/** The account's own email, when the access token's claims carry one. */
	email?: string;
	/** The plan name the token reports (Max, Pro, Plus...), when it does. */
	plan?: string;
	credential: Credential;
	createdAt: string;
}

/** Bambao's file next to auth.json. */
const ACCOUNTS_FILE = "bambao-accounts.json";

interface AccountsFile {
	version: 1;
	/** Every account, by Bambao id. */
	accounts: StoredAccount[];
	/** The account whose credential is the one in auth.json, by Bambao id. */
	current: Record<string, string>;
}

/** What the token says about whose account it is. PI keeps these under `extra`; the claims live in the access token. */
function claimsOf(credential: Credential): Record<string, unknown> {
	if (credential.type !== "oauth") return {};
	const claims: Record<string, unknown> = { ...(credential as Record<string, unknown>) };
	try {
		const payload = (credential.access ?? "").split(".")[1];
		if (payload) {
			const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown;
			if (decoded && typeof decoded === "object") Object.assign(claims, decoded as Record<string, unknown>);
		}
	} catch {
		// A token that is not a JWT (Gemini, Copilot) simply says nothing about the account.
	}
	return claims;
}

/** A stable id for a credential, so signing in to the same account twice updates it instead of adding a copy. */
export function accountIdentity(provider: string, credential: Credential): string {
	if (credential.type === "oauth") {
		const claims = claimsOf(credential);
		const auth = claims["https://api.openai.com/auth"] as Record<string, unknown> | undefined;
		const stable =
			(claims.email as string | undefined) ??
			(claims.preferred_username as string | undefined) ??
			(claims.sub as string | undefined) ??
			(auth?.chatgpt_account_id as string | undefined) ??
			(claims.account_id as string | undefined);
		if (stable) return `oauth:${stable}`;
		// A vendor whose token carries no identity: the refresh token is the only thing that tells two accounts apart.
		return `refresh:${credential.refresh}`;
	}
	return `key:${credential.key ?? ""}`;
}

/** A display name for a new account: its email when the token says one, else a numbered name. */
export function describeAccount(provider: string, credential: Credential, index: number): Pick<StoredAccount, "name" | "email" | "plan"> {
	if (credential.type !== "oauth") return { name: `账号 ${index + 1}` };
	const claims = claimsOf(credential);
	const email = typeof claims.email === "string" ? claims.email : typeof claims.preferred_username === "string" ? claims.preferred_username : undefined;
	const plan = typeof claims.plan === "string" ? claims.plan : undefined;
	return { ...(email ? { email, name: email } : { name: `${provider} 账号 ${index + 1}` }), ...(plan ? { plan } : {}) };
}

async function readJson<T>(path: string, fallback: T): Promise<T> {
	try {
		return JSON.parse(await readFile(path, "utf8")) as T;
	} catch {
		return fallback;
	}
}

async function writeJsonAtomic(path: string, data: unknown): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.tmp`;
	await writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
	await rename(tmp, path);
}

export interface MultiAccountStorageOptions {
	/** PI's own auth.json: the current account's credential. Read and written in PI's own file format. */
	authPath: string;
	/** Where Bambao keeps the other accounts. */
	file?: string;
	/** Called when Bambao changes accounts itself (switch, remove), so pickers and the UI can refresh. */
	onChange?: () => void;
}

/**
 * A `CredentialStore` over several accounts per provider. Reads and writes go to the current account; the others
 * are kept in {@link file} and only touch auth.json when they become current.
 */
export class MultiAccountStorage implements CredentialStore {
	/** auth.json itself, read and written atomically so the PI TUI sees the same current account. */
	private readonly authPath: string;
	private readonly file: string;
	private readonly onChange?: () => void;
	/** File contents, loaded once; every change writes it back. */
	private state: AccountsFile | undefined;
	private loading: Promise<AccountsFile> | undefined;
	/** Vendors with an "another account" sign-in under way: what lands next is a new account, not a new token. */
	private readonly adding = new Set<string>();
	/** Per-provider write chain, the same serialization the in-memory store keeps. */
	private readonly chains = new Map<string, Promise<unknown>>();

	constructor(options: MultiAccountStorageOptions) {
		this.authPath = options.authPath;
		this.file = options.file ?? join(dirname(options.authPath), ACCOUNTS_FILE);
		this.onChange = options.onChange;
	}

	// ---------- auth.json (PI's format: one credential per provider) ----------

	private async readAuthFile(): Promise<Record<string, Credential>> {
		try {
			const raw = JSON.parse(await readFile(this.authPath, "utf8")) as unknown;
			return raw && typeof raw === "object" ? (raw as Record<string, Credential>) : {};
		} catch {
			return {};
		}
	}

	/** Keeps anything else in the file (other providers, keys PI or a hand edit put there) as it was. */
	private async writeAuthFile(provider: string, credential: Credential | undefined): Promise<void> {
		const all = await this.readAuthFile();
		if (credential) all[provider] = credential;
		else delete all[provider];
		await writeJsonAtomic(this.authPath, all);
	}

	private async load(): Promise<AccountsFile> {
		if (this.state) return this.state;
		this.loading ??= readJson<AccountsFile>(this.file, { version: 1, accounts: [], current: {} }).then((raw) => {
			const accounts = Array.isArray(raw?.accounts) ? raw.accounts.filter(isStoredAccount) : [];
			const current = raw?.current && typeof raw.current === "object" ? { ...raw.current } : {};
			this.state = { version: 1, accounts, current };
			return this.state;
		});
		await this.loading;
		// biome-ignore lint/style/noNonNullAssertion: load() sets it before resolving.
		return this.state!;
	}

	private async save(): Promise<void> {
		if (this.state) await writeJsonAtomic(this.file, this.state);
	}

	/** Appends a write per provider, so a refresh and a switch cannot interleave. */
	private enqueue<T>(providerId: string, task: () => Promise<T>): Promise<T> {
		const previous = this.chains.get(providerId) ?? Promise.resolve();
		const queued = (async () => {
			await previous.catch(() => {});
			return task();
		})();
		const tail = queued.catch(() => {});
		this.chains.set(providerId, tail);
		void tail.then(() => {
			if (this.chains.get(providerId) === tail) this.chains.delete(providerId);
		});
		return queued;
	}

	/**
	 * The current account, when `credential` may be its next token. A token that names nobody (Anthropic) is only told
	 * apart by its refresh token, which changes at every refresh and would otherwise add the same account again.
	 */
	private rotationOf(state: AccountsFile, providerId: string, credential: Credential): StoredAccount | undefined {
		const unnamed = (c: Credential): boolean => accountIdentity(providerId, c).startsWith("refresh:");
		if (this.adding.has(providerId) || !unnamed(credential)) return undefined;
		const current = state.accounts.find((a) => a.provider === providerId && a.id === state.current[providerId]);
		return current && unnamed(current.credential) ? current : undefined;
	}

	/** Records the credential PI just stored; `replaces` says it took the place of the one in auth.json. */
	private async remember(providerId: string, credential: Credential, replaces: boolean): Promise<void> {
		const state = await this.load();
		const wanted = accountIdentity(providerId, credential);
		let account = state.accounts.find((a) => a.provider === providerId && accountIdentity(providerId, a.credential) === wanted);
		if (!account && replaces) account = this.rotationOf(state, providerId, credential);
		if (!account) {
			const index = state.accounts.filter((a) => a.provider === providerId).length;
			account = { id: newId(), provider: providerId, ...describeAccount(providerId, credential, index), credential, createdAt: new Date().toISOString() };
			state.accounts.push(account);
		} else {
			account.credential = credential;
		}
		this.adding.delete(providerId);
		state.current[providerId] = account.id;
		await this.save();
	}

	/**
	 * A credential PI read from auth.json that Bambao does not know yet (signed in from the PI TUI, or the file was
	 * edited by hand) becomes the current account, so the account list never loses a sign-in.
	 */
	private async adopt(providerId: string, credential: Credential): Promise<void> {
		const state = await this.load();
		const wanted = accountIdentity(providerId, credential);
		let account = state.accounts.find((a) => a.provider === providerId && accountIdentity(providerId, a.credential) === wanted);
		if (!account) {
			// PI's terminal only refreshes a token that has run out; replacing a live one is another sign-in.
			const rotated = this.rotationOf(state, providerId, credential);
			if (rotated?.credential.type === "oauth" && rotated.credential.expires <= Date.now()) {
				rotated.credential = credential;
				account = rotated;
			} else {
				const index = state.accounts.filter((a) => a.provider === providerId).length;
				account = { id: newId(), provider: providerId, ...describeAccount(providerId, credential, index), credential, createdAt: new Date().toISOString() };
				state.accounts.push(account);
			}
			await this.save();
		}
		state.current[providerId] = account.id;
	}

	// ---------- CredentialStore ----------

	async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		const credential = (await this.readAuthFile())[providerId];
		if (credential) await this.adopt(providerId, credential).catch(() => undefined);
		return credential;
	}

	async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		const all = await this.readAuthFile();
		return Object.entries(all).map(([providerId, credential]) => ({ providerId, type: credential.type }));
	}

	modify(providerId: string, fn: (current: Credential | undefined) => Promise<Credential | undefined>, options?: AuthOperationOptions): Promise<Credential | undefined> {
		return this.enqueue(providerId, async () => {
			const current = (await this.readAuthFile())[providerId];
			// The list must know which account is in auth.json before that entry is replaced.
			if (current) await this.adopt(providerId, current).catch(() => undefined);
			const next = await fn(current);
			if (next === undefined) return current;
			await this.writeAuthFile(providerId, next);
			// PI refreshing the token, or a sign-in: the current account owns whatever is now in auth.json.
			await this.remember(providerId, next, current !== undefined);
			this.onChange?.();
			return next;
		});
	}

	async delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
		await this.enqueue(providerId, async () => {
			await this.writeAuthFile(providerId, undefined);
			// The current account signed out; if another remains, it becomes current.
			await this.removeCurrent(providerId);
			this.onChange?.();
		});
	}

	// ---------- accounts ----------

	async accounts(provider: string): Promise<SubscriptionAccount[]> {
		// A sign-in made outside Bambao (the PI TUI's /login, or a hand-edited auth.json) is learned here too.
		const live = (await this.readAuthFile())[provider];
		if (live) await this.adopt(provider, live).catch(() => undefined);
		const state = await this.load();
		const currentId = state.current[provider];
		return state.accounts
			.filter((a) => a.provider === provider)
			.map((a) => ({ id: a.id, name: a.name, ...(a.email ? { email: a.email } : {}), ...(a.plan ? { plan: a.plan } : {}), current: a.id === currentId }));
	}

	/** The credential of one account, for the quota check and for switching to it. */
	async credentialOf(provider: string, id: string): Promise<Credential | undefined> {
		await this.accounts(provider);
		const state = await this.load();
		return state.accounts.find((a) => a.provider === provider && a.id === id)?.credential;
	}

	/**
	 * Before signing in to another account of a vendor: the current credential goes into the list and auth.json is
	 * cleared, so whatever PI stores for the sign-in is a new entry, not an overwrite of the account in use.
	 */
	async prepareExtra(provider: string): Promise<void> {
		await this.enqueue(provider, async () => {
			const state = await this.load();
			if (!state.current[provider]) return;
			this.adding.add(provider);
			await this.settleCurrent(provider);
			await this.save();
			await this.writeAuthFile(provider, undefined);
		});
	}

	/** Makes one account current: its credential goes into auth.json, the one leaving is already in the list. */
	async switchTo(provider: string, id: string): Promise<void> {
		await this.enqueue(provider, async () => {
			const state = await this.load();
			const account = state.accounts.find((a) => a.provider === provider && a.id === id);
			if (!account) return;
			await this.settleCurrent(provider);
			this.adding.delete(provider);
			await this.writeAuthFile(provider, account.credential);
			state.current[provider] = account.id;
			await this.save();
			this.onChange?.();
		});
	}

	async rename(provider: string, id: string, name: string): Promise<void> {
		const state = await this.load();
		const account = state.accounts.find((a) => a.provider === provider && a.id === id);
		if (!account) return;
		account.name = name.trim() || account.name;
		await this.save();
	}

	async remove(provider: string, id: string): Promise<void> {
		await this.enqueue(provider, async () => {
			const state = await this.load();
			const currentId = state.current[provider];
			state.accounts = state.accounts.filter((a) => !(a.provider === provider && a.id === id));
			if (currentId === id) {
				const next = state.accounts.find((a) => a.provider === provider);
				if (next) {
					await this.writeAuthFile(provider, next.credential);
					state.current[provider] = next.id;
				} else {
					await this.writeAuthFile(provider, undefined);
					delete state.current[provider];
				}
			}
			await this.save();
			this.onChange?.();
		});
	}

	/** Refreshes the outgoing account's stored copy from auth.json (PI may have rotated its token since). */
	private async settleCurrent(provider: string): Promise<void> {
		const state = this.state;
		if (!state) return;
		const currentId = state.current[provider];
		const current = state.accounts.find((a) => a.provider === provider && a.id === currentId);
		if (!current) return;
		const live = (await this.readAuthFile())[provider];
		if (live) current.credential = live;
	}

	private async removeCurrent(provider: string): Promise<void> {
		const state = await this.load();
		const currentId = state.current[provider];
		if (!currentId) return;
		const next = state.accounts.find((a) => a.provider === provider && a.id !== currentId);
		state.accounts = state.accounts.filter((a) => !(a.provider === provider && a.id === currentId));
		if (next) {
			await this.writeAuthFile(provider, next.credential);
			state.current[provider] = next.id;
		} else {
			delete state.current[provider];
		}
		await this.save();
	}

	/** The account currently in auth.json. */
	async current(provider: string): Promise<SubscriptionAccount | undefined> {
		const all = await this.accounts(provider);
		return all.find((a) => a.current);
	}
}

function isStoredAccount(v: unknown): v is StoredAccount {
	if (!v || typeof v !== "object") return false;
	const a = v as Record<string, unknown>;
	return typeof a.id === "string" && typeof a.provider === "string" && typeof a.name === "string" && !!a.credential && typeof (a.credential as Credential).type === "string";
}

let seq = 0;
function newId(): string {
	seq = (seq + 1) % 1_000_000;
	return `acc_${Date.now().toString(36)}_${seq.toString(36)}`;
}
