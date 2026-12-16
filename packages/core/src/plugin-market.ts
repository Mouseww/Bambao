// Plugin market on the app side: installs a listed version after checking it here, keeps a record of what came from the
// market, asks Center for updates and revoked versions, and turns a local folder plugin into a bundle to publish.
// The analysis is re-run here on purpose: Center's result is a claim, the code is what gets installed.

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
	AppError,
	analyzePlugin,
	blocking,
	bundleProblems,
	canonicalBundle,
	PLUGIN_BUNDLE_FORMAT,
	PLUGIN_LIMITS,
	permissionsOf,
	type LocalPluginDraft,
	type MarketInstalledPlugin,
	type MarketInstallState,
	type PluginAnalysis,
	type PluginBundle,
	type PluginBundleFile,
	type PluginInfo,
	type PluginInstallResult,
	type PluginManifest,
	type PluginPermissions,
	type PluginPublishInput,
} from "@bambao/protocol";

export interface PluginMarketDeps {
	/** The app's data folder: plugins live in `<dataDir>/plugins/<name>`. */
	dataDir: string;
	plugins: {
		list(): PluginInfo[];
		install(input: { name: string; files: PluginBundleFile[]; version?: string }): Promise<PluginInstallResult>;
		setEnabled(id: string, enabled: boolean): Promise<PluginInfo>;
	};
	/** `CenterService.market`: refusals come back as `{ error: { code, data? } }`. */
	center: (method: "GET" | "POST" | "DELETE", path: string, opts?: { query?: Record<string, string>; body?: unknown }) => Promise<unknown>;
	now?: () => number;
}

interface Record_ {
	name: string;
	version: string;
	sha256: string;
	manifest: PluginManifest;
	installedAt: number;
	revoked?: { version: string; note: string };
}

interface Stored {
	plugins: Record_[];
	checkedAt?: number;
}

type Update = NonNullable<MarketInstalledPlugin["update"]>;

export const bundleSha = (b: PluginBundle): string => createHash("sha256").update(canonicalBundle(b)).digest("hex");
const dirId = (name: string) => `directory:${name}`;
const refusal = (r: unknown): string | undefined => {
	const e = (r as { error?: { code?: unknown } } | null)?.error;
	return e && typeof e.code === "string" ? e.code : undefined;
};
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

export class PluginMarket {
	private readonly deps: PluginMarketDeps;
	private updates = new Map<string, Update>();
	private queue: Promise<unknown> = Promise.resolve();

	constructor(deps: PluginMarketDeps) {
		this.deps = deps;
	}

	private get file(): string {
		return join(this.deps.dataDir, "plugin-data", "market", "installed.json");
	}
	private folder(name: string): string {
		return join(this.deps.dataDir, "plugins", name);
	}
	private now(): number {
		return (this.deps.now ?? Date.now)();
	}

	private async load(): Promise<Stored> {
		try {
			const raw = JSON.parse(await readFile(this.file, "utf8")) as Stored;
			return { plugins: Array.isArray(raw.plugins) ? raw.plugins : [], ...(typeof raw.checkedAt === "number" ? { checkedAt: raw.checkedAt } : {}) };
		} catch {
			return { plugins: [] };
		}
	}

	private async save(s: Stored): Promise<void> {
		await mkdir(dirname(this.file), { recursive: true });
		const tmp = `${this.file}.tmp`;
		await writeFile(tmp, JSON.stringify(s, null, 2));
		await rename(tmp, this.file);
	}

	/** Runs record changes one at a time, so a check and an install do not overwrite each other. */
	private serial<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.queue.then(fn, fn);
		this.queue = run.catch(() => {});
		return run;
	}

	/** The text files of a folder plugin, as the app wrote them (its generated package.json left out). */
	async filesOf(name: string): Promise<PluginBundleFile[]> {
		const root = this.folder(name);
		const out: PluginBundleFile[] = [];
		const walk = async (rel: string): Promise<void> => {
			for (const entry of await readdir(join(root, rel), { withFileTypes: true })) {
				const path = rel ? `${rel}/${entry.name}` : entry.name;
				if (entry.name === "node_modules" || entry.name.startsWith(".git")) continue;
				if (entry.isDirectory()) await walk(path);
				else if (entry.isFile() && path !== "package.json") {
					if (out.length >= PLUGIN_LIMITS.files) throw new AppError("pluginMarketBadBundle", { detail: `more than ${PLUGIN_LIMITS.files} files` });
					out.push({ path, content: await readFile(join(root, path), "utf8") });
				}
			}
		};
		await walk("");
		return out.sort((a, b) => (a.path < b.path ? -1 : 1));
	}

	private async diskSha(r: Record_): Promise<string | undefined> {
		try {
			return bundleSha({ format: PLUGIN_BUNDLE_FORMAT, formatVersion: 1, manifest: r.manifest, files: await this.filesOf(r.name) });
		} catch {
			return undefined;
		}
	}

	private async view(s: Stored): Promise<MarketInstallState> {
		const plugins: MarketInstalledPlugin[] = [];
		for (const r of s.plugins) {
			const update = this.updates.get(r.name);
			plugins.push({
				name: r.name,
				version: r.version,
				sha256: r.sha256,
				displayName: r.manifest.displayName,
				...(r.manifest.icon ? { icon: r.manifest.icon } : {}),
				permissions: r.manifest.permissions,
				installedAt: r.installedAt,
				modified: (await this.diskSha(r)) !== r.sha256,
				...(r.revoked ? { revoked: r.revoked } : {}),
				...(update ? { update } : {}),
			});
		}
		return { plugins, ...(s.checkedAt ? { checkedAt: s.checkedAt } : {}) };
	}

	async installed(): Promise<MarketInstallState> {
		const s = await this.load();
		// A market plugin deleted from the plugins page leaves its record behind: drop it.
		const present = new Set(this.deps.plugins.list().filter((p) => p.source === "directory").map((p) => p.id));
		const kept = s.plugins.filter((r) => present.has(dirId(r.name)));
		if (kept.length !== s.plugins.length) await this.serial(() => this.save({ ...s, plugins: kept }));
		return this.view({ ...s, plugins: kept });
	}

	/** Downloads one listed version, checks it here and installs it. Nothing is written when a check fails. */
	async install(name: string, version: string): Promise<PluginInstallResult> {
		const s = await this.load();
		const known = s.plugins.find((r) => r.name === name);
		if (!known && this.deps.plugins.list().some((p) => p.id === dirId(name))) throw new AppError("pluginMarketLocalName", { name });

		const res = await this.deps.center("GET", `/api/v1/market/plugins/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}/bundle`);
		const code = refusal(res);
		if (code) throw new AppError("pluginMarketRefused", { code });
		const { bundle, sha256, analysis } = (res ?? {}) as { bundle?: unknown; sha256?: unknown; analysis?: PluginAnalysis };
		const problems = bundleProblems(bundle);
		if (problems.length) throw new AppError("pluginMarketBadBundle", { detail: problems[0]! });
		const b = bundle as PluginBundle;
		if (b.manifest.name !== name || b.manifest.version !== version) throw new AppError("pluginMarketBadBundle", { detail: "name or version" });
		if (typeof sha256 !== "string" || bundleSha(b) !== sha256) throw new AppError("pluginMarketHashMismatch");

		const local = analyzePlugin(b.files, b.manifest.permissions);
		const blocks = blocking(local);
		if (blocks.length) throw new AppError("pluginMarketBlocked", { detail: `${blocks[0]!.rule}${blocks[0]!.detail ? ` ${blocks[0]!.detail}` : ""}` });
		if (!analysis || !sameSet(local.capabilities, analysis.capabilities ?? []) || !sameSet(local.hosts, analysis.hosts ?? [])) {
			throw new AppError("pluginMarketAnalysisMismatch", { detail: local.capabilities.join(", ") || "-" });
		}

		const result = await this.deps.plugins.install({ name, files: b.files, version });
		await this.serial(async () => {
			const now = await this.load();
			const rec: Record_ = { name, version, sha256, manifest: b.manifest, installedAt: this.now() };
			await this.save({ ...now, plugins: [...now.plugins.filter((r) => r.name !== name), rec] });
		});
		this.updates.delete(name);
		// Counting is a courtesy: never fail or wait on it.
		void this.deps.center("POST", `/api/v1/market/plugins/${encodeURIComponent(name)}/installs`).catch(() => {});
		return result;
	}

	/**
	 * Asks Center about every market plugin installed here. A revoked version is switched off at once and stays marked;
	 * newer listed versions are remembered for the plugins page.
	 */
	async check(): Promise<MarketInstallState> {
		const s = await this.load();
		if (!s.plugins.length) return this.view(s);
		const res = await this.deps.center("POST", "/api/v1/market/plugins/check", { body: { installed: s.plugins.map((r) => ({ name: r.name, version: r.version })) } });
		const code = refusal(res);
		if (code) throw new AppError("pluginMarketRefused", { code });
		const { updates = [], revoked = [] } = (res ?? {}) as { updates?: (Update & { name: string })[]; revoked?: { name: string; version: string; note: string }[] };
		this.updates = new Map(updates.filter((u) => typeof u?.name === "string").map(({ name, ...u }) => [name, u]));
		return this.serial(async () => {
			const now = await this.load();
			for (const r of now.plugins) {
				const hit = revoked.find((x) => x.name === r.name && x.version === r.version);
				if (!hit || r.revoked?.version === r.version) continue;
				r.revoked = { version: r.version, note: typeof hit.note === "string" ? hit.note : "" };
				await this.deps.plugins.setEnabled(dirId(r.name), false).catch(() => {});
			}
			now.checkedAt = this.now();
			await this.save(now);
			return this.view(now);
		});
	}

	/** Forgets a market plugin after it was deleted from the plugins page. */
	async forget(name: string): Promise<void> {
		this.updates.delete(name);
		await this.serial(async () => {
			const s = await this.load();
			if (s.plugins.some((r) => r.name === name)) await this.save({ ...s, plugins: s.plugins.filter((r) => r.name !== name) });
		});
	}

	/** A local folder plugin as it would go to the market: what the publish dialog shows before anything is sent. */
	async local(name: string): Promise<LocalPluginDraft> {
		const info = this.deps.plugins.list().find((p) => p.id === dirId(name));
		if (!info) throw new AppError("pluginMarketNotLocal", { name });
		const files = await this.filesOf(name);
		const analysis = analyzePlugin(files);
		const pkg = await readFile(join(this.folder(name), "package.json"), "utf8").then((t) => JSON.parse(t) as { version?: unknown }, () => ({}) as { version?: unknown });
		return {
			name,
			...(typeof pkg.version === "string" ? { version: pkg.version } : {}),
			files: files.map((f) => ({ path: f.path, bytes: Buffer.byteLength(f.content, "utf8") })),
			analysis,
			permissions: permissionsOf(analysis),
		};
	}

	/** Builds the bundle from the plugin's folder (permissions from the analysis) and sends it to Center. */
	async publish(input: PluginPublishInput): Promise<unknown> {
		const info = this.deps.plugins.list().find((p) => p.id === dirId(input.name));
		if (!info) throw new AppError("pluginMarketNotLocal", { name: input.name });
		const files = await this.filesOf(input.name);
		const permissions: PluginPermissions = permissionsOf(analyzePlugin(files));
		const manifest: PluginManifest = {
			name: input.name,
			version: input.version.trim(),
			displayName: input.displayName.trim(),
			description: input.description.trim(),
			category: input.category,
			...(input.icon?.trim() ? { icon: input.icon.trim() } : {}),
			...(input.license?.trim() ? { license: input.license.trim() } : {}),
			...(input.homepage?.trim() ? { homepage: input.homepage.trim() } : {}),
			permissions,
		};
		const bundle: PluginBundle = { format: PLUGIN_BUNDLE_FORMAT, formatVersion: 1, manifest, files };
		const problems = bundleProblems(bundle);
		if (problems.length) return { error: { code: "invalid_request", data: { reason: "bundle", problems } } };
		const blocks = blocking(analyzePlugin(files, permissions));
		if (blocks.length) return { error: { code: "invalid_request", data: { reason: "analysis", findings: blocks } } };
		return this.deps.center("POST", "/api/v1/market/plugins", { body: { bundle, note: input.note.trim() } });
	}
}
