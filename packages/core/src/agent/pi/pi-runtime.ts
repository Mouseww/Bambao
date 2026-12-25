// PiRuntime: the in-process PI agent behind the AgentRuntime interface. Owns everything PI-specific that
// used to sit in host.ts: the ModelRuntime, resource loading, session creation and native storage.
import { existsSync } from "node:fs";
import { cp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
	createAgentSession,
	createCodemodeExtension,
	createMcpExtension,
	createToolSearchExtension,
	DefaultResourceLoader,
	getAgentDir,
	type InlineExtension,
	ModelRuntime,
	SessionManager,
	SettingsManager,
	VERSION as PI_VERSION,
} from "@earendil-works/pi-coding-agent";
import { parsePiModels, toProviderConfig } from "@bambao/gateway";
import { AppError, encodeError, type ModelInfo, type SubscriptionAccount, type ThinkingLevel, type UsageStats } from "@bambao/protocol";
import { createPiRunner, SUBAGENT_TOOL, type SubagentRuntime } from "@bambao/subagents";
import { Harness } from "./harness/extension.ts";
import type { ToolScene } from "./harness/tool-groups.ts";
import { oversizedImageGuard, skipPiImageAutoResize } from "../../images.ts";
import type { PermissionGate } from "../../permission-gate.ts";
import { pluginBuilderExtension } from "../../plugin-tool.ts";
import type { Runtime } from "../../runtime.ts";
import { UsageIndex } from "../../usage.ts";
import type { AgentRuntime, GatewayChoice, NativeSessionInfo, ResumeInit, RuntimeHealth, RuntimeSession, SessionInit, SessionRef } from "../types.ts";
import { keepCatalogFresh } from "./catalog-refresh.ts";
import { PendingForks } from "./forks.ts";
import { SessionScanner } from "./session-scan.ts";
import { DEFAULT_COMPACT_PERCENT } from "./compaction.ts";
import { FreehandController } from "./freehand-extension.ts";
import { raiseRetryBudget } from "./retry.ts";
import { PiRuntimeSession } from "./pi-session.ts";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { readQuota, readQuotaWithToken, tokenOf } from "./subscription-quota.ts";
import { SubscriptionLogins } from "./subscriptions.ts";
import { PackageInstallLimit } from "./bounded-resolve.ts";
import { MultiAccountStorage } from "./subscription-accounts.ts";
import { geminiCliProvider } from "./gemini-cli/provider.ts";
import { antigravityProvider } from "./antigravity/provider.ts";
import { createDeviceProvider, type DeviceLink, type DeviceProviderSpec } from "../../devices/pi-provider.ts";
import type { PiServeSource } from "../../devices/pi-serve.ts";
import { deviceIdOf, isDeviceProvider } from "../../devices/pi-wire.ts";

// Mirrors PI's CLI built-ins (main() adds them for the TUI); names keep `builtin:<name>` settings working.
const builtInExtensions: InlineExtension[] = [
	{ name: "codemode", factory: createCodemodeExtension(), replaceable: true, builtin: true },
	{ name: "tool-search", factory: createToolSearchExtension(), replaceable: true, builtin: true },
	{ name: "mcp", factory: createMcpExtension(), replaceable: true, builtin: true },
];

/** How long package/skill discovery results are shared between sessions opened close together. */
const DISCOVERY_TTL_MS = 10_000;

export interface PiRuntimeOptions {
	/** The bootstrapped Bambao runtime: plugins, dynamic extension and gateway config. */
	runtime: Runtime;
	/** Working directory for host-level settings. */
	cwd: string;
	/** The user's sign-ins changed (an account switch or failover): model lists may need a refresh. */
	onAccountsChanged?: () => void;
}

export class PiRuntime implements AgentRuntime {
	readonly kind = "pi" as const;
	readonly modelRuntime: ModelRuntime;
	readonly agentDir: string;
	private readonly runtime: Runtime;
	private readonly cwd: string;
	/** The host's change notice; set once the host exists. */
	private accountsChanged: () => void = () => undefined;
	private registered = new Set<string>();
	private settingsManager: SettingsManager | undefined;
	/** Managers of forked sessions that have not been resumed yet; dropped when the session that made them is disposed. */
	private readonly forks = new PendingForks();
	private subscriptions: SubscriptionLogins | undefined;
	/** Several sign-ins per vendor: a CredentialStore over PI's auth.json plus Bambao's extra accounts. */
	readonly accounts: MultiAccountStorage;
	/** Provider id (`device:<id>`) -> the device it stands for, with B's models. */
	private devices = new Map<string, DeviceProviderSpec>();
	private deviceOnline: (deviceId: string) => boolean = () => false;

	private constructor(options: PiRuntimeOptions, agentDir: string, modelRuntime: ModelRuntime, accounts: MultiAccountStorage) {
		this.accountsChanged = options.onAccountsChanged ?? (() => undefined);
		this.runtime = options.runtime;
		this.cwd = options.cwd;
		this.agentDir = agentDir;
		this.modelRuntime = modelRuntime;
		this.accounts = accounts;
	}

	static async start(options: PiRuntimeOptions): Promise<PiRuntime> {
		const agentDir = getAgentDir();
		// Shares PI's auth.json/models.json so `/login` credentials from the TUI work here too; the extra accounts of a
		// vendor live in Bambao's own file next to auth.json.
		const accounts = new MultiAccountStorage({ authPath: join(agentDir, "auth.json"), file: join(agentDir, "bambao-accounts.json") });
		const modelRuntime = await ModelRuntime.create({ credentials: accounts, modelsPath: join(agentDir, "models.json") });
		// Subscriptions PI does not carry itself (it dropped Gemini CLI and Antigravity in 0.71); a failure only loses that vendor.
		const own: [string, () => Parameters<typeof modelRuntime.registerNativeProvider>[0]][] = [
			["Gemini CLI", () => geminiCliProvider(modelRuntime.getModels("google"))],
			["Antigravity", () => antigravityProvider()],
		];
		for (const [name, make] of own) {
			try {
				modelRuntime.registerNativeProvider(make());
			} catch (err) {
				console.warn(`[prometheus] ${name} provider unavailable: ${err instanceof Error ? err.message : err}`);
			}
		}
		const runtime = new PiRuntime(options, agentDir, modelRuntime, accounts);
		runtime.prewarm();
		return runtime;
	}

	/**
	 * Does the slow first-time work in the background, so the first chat the user opens and the first visit to the
	 * statistics page are not the ones that pay for it: loading PI's extension code and scanning skills, and building
	 * the usage index of existing transcripts. Failures are ignored; the real calls then do the work themselves.
	 */
	private prewarm(): void {
		const timer = setTimeout(() => {
			// Opening a chat waits for this instead of repeating it: two loaders loading the same extension code at once
			// would both block the event loop, which is the stutter the warm-up is meant to prevent.
			this.warming = (async () => {
				try {
					const loader = new DefaultResourceLoader({ cwd: this.cwd, agentDir: this.agentDir, extensionFactories: builtInExtensions });
					const restore = this.withDiscoveryCache(loader, this.cwd);
					try {
						await loader.reload();
					} finally {
						restore();
					}
				} catch {
					// Nothing to warm.
				}
			})();
			// The usage index reads in slices and yields between them, so it can run alongside whatever the user does.
			void this.warming.then(() => this.collectUsage(0)).catch(() => undefined);
			keepCatalogFresh(this.modelRuntime, () => this.accountsChanged());
		// Not at once: the warm-up loads a lot of code on the one event loop, and the first screen's requests (which start
		// right as the server comes up) would wait behind it. A new chat that opens sooner just waits for it, as before.
		}, 4000);
		timer.unref?.();
	}

	private warming: Promise<void> | undefined;

	get version(): string {
		return PI_VERSION;
	}

	async probe(): Promise<RuntimeHealth> {
		return { available: true, version: PI_VERSION };
	}

	// ---------- models & gateways ----------

	async listModels(gateway: GatewayChoice): Promise<ModelInfo[]> {
		const models = await this.modelRuntime.getAvailable();
		return models
			.filter((m) => gateway.mode === "native" || m.provider === gateway.gatewayId)
			.map((m): ModelInfo => {
				const info: ModelInfo = {
					provider: m.provider,
					id: m.id,
					name: m.name,
					reasoning: Boolean(m.reasoning),
					vision: Array.isArray(m.input) && m.input.includes("image"),
					contextWindow: m.contextWindow,
					thinkingLevels: getSupportedThinkingLevels(m) as ThinkingLevel[],
				};
				return isDeviceProvider(m.provider) ? this.withDevice(info) : info;
			});
	}

	/** A device model carries its device (name, online) and how that device pays for it. */
	private withDevice(info: ModelInfo): ModelInfo {
		const spec = this.devices.get(info.provider);
		const deviceId = deviceIdOf(info.provider) ?? "";
		const source = spec?.models.find((d) => `${d.provider}/${d.id}` === info.id);
		return {
			...info,
			device: { id: deviceId, name: spec?.name || deviceId, online: this.deviceOnline(deviceId) },
			...(source ? { credential: source.credential, thinkingLevels: source.thinkingLevels as ThinkingLevel[] } : {}),
		};
	}

	/**
	 * Registers one provider per device (`device:<id>`), configured once this resolves, and drops the ones no longer listed. Re-registering an id
	 * replaces it; providers of devices that went offline stay (the caller keeps listing them), so sessions on them
	 * keep their model and fail per request instead of being moved to another model.
	 */
	async setDeviceProviders(specs: readonly DeviceProviderSpec[], link: DeviceLink & { online: (deviceId: string) => boolean }): Promise<void> {
		this.deviceOnline = (id) => link.online(id);
		const next = new Map<string, DeviceProviderSpec>();
		for (const spec of specs) {
			// One malformed entry (say from an old cache) must not keep the other devices, or start(), from working.
			try {
				const provider = createDeviceProvider(spec, link);
				this.modelRuntime.registerNativeProvider(provider);
				next.set(provider.id, spec);
			} catch (err) {
				console.warn(`[prometheus] device provider for ${String(spec?.deviceId)} unavailable: ${err instanceof Error ? err.message : err}`);
			}
		}
		for (const id of this.devices.keys()) if (!next.has(id)) this.modelRuntime.unregisterProvider(id);
		this.devices = next;
		// Registration alone leaves a provider unconfigured until PI's next availability pass, and a session opened
		// before that would not get its device model back. Registering starts a pass of its own, and whichever starts
		// last discards the other, so one awaited refresh is not always enough.
		const unsettled = (): boolean => [...next.keys()].some((id) => !this.modelRuntime.hasConfiguredAuth(id));
		for (let attempt = 0; attempt < 3 && unsettled(); attempt++) await this.modelRuntime.refresh({ allowNetwork: false }).catch(() => undefined);
	}

	/** What this machine offers its other devices: its available models and a way to stream them. */
	deviceServeSource(hidden: () => readonly string[]): PiServeSource {
		return {
			version: () => this.version,
			available: () => this.modelRuntime.getAvailable(),
			hidden,
			isSubscription: (provider) => this.modelRuntime.isUsingSubscription(provider),
			thinkingLevels: (model) => getSupportedThinkingLevels(model),
			getModel: (provider, id) => this.modelRuntime.getModel(provider, id),
			streamSimple: (model, context, options) => this.modelRuntime.streamSimple(model, context, options),
		};
	}

	/** Every model of one provider the account can use, hidden or not. */
	async listProviderModels(provider: string): Promise<ModelInfo[]> {
		return (await this.listModels({ mode: "native" })).filter((m) => m.provider === provider);
	}

	getModel(provider: string, id: string): ReturnType<ModelRuntime["getModel"]> {
		return this.modelRuntime.getModel(provider, id);
	}

	thinkingLevels(model: Parameters<ModelRuntime["streamSimple"]>[0]): ThinkingLevel[] {
		return getSupportedThinkingLevels(model);
	}

	getModels(): ReturnType<ModelRuntime["getModels"]> {
		return this.modelRuntime.getModels();
	}

	completeSimple(...args: Parameters<ModelRuntime["completeSimple"]>): ReturnType<ModelRuntime["completeSimple"]> {
		return this.modelRuntime.completeSimple(...args);
	}

	streamSimple(...args: Parameters<ModelRuntime["streamSimple"]>): ReturnType<ModelRuntime["streamSimple"]> {
		return this.modelRuntime.streamSimple(...args);
	}

	/** Ids of the Bambao gateways currently registered as PI providers. */
	get registeredGateways(): ReadonlySet<string> {
		return this.registered;
	}

	/** Gateways declared in the PI agent's own models.json (the file PI's /login and manual setups use). */
	async readPiGateways(): Promise<ReturnType<typeof parsePiModels>> {
		let raw: string;
		try {
			raw = await readFile(join(this.agentDir, "models.json"), "utf8");
		} catch {
			return [];
		}
		const auth = await readFile(join(this.agentDir, "auth.json"), "utf8").then(
			(a) => {
				try {
					return JSON.parse(a) as unknown;
				} catch {
					return undefined;
				}
			},
			() => undefined,
		);
		try {
			return parsePiModels(JSON.parse(raw), process.env, auth);
		} catch {
			throw new AppError("catalogInvalid");
		}
	}

	/** Registers the enabled Bambao gateways as PI providers and drops the ones that went away. */
	syncGateways(): void {
		const next = new Set<string>();
		for (const g of this.runtime.config.gateways()) {
			if (g.enabled === false) continue;
			try {
				const config = toProviderConfig(g);
				this.modelRuntime.registerProvider(g.id, config as Parameters<ModelRuntime["registerProvider"]>[1]);
				next.add(g.id);
			} catch (err) {
				console.warn(`[prometheus] 网关注册失败 ${g.id}: ${err instanceof Error ? err.message : err}`);
			}
		}
		for (const id of this.registered) if (!next.has(id)) this.modelRuntime.unregisterProvider(id);
		this.registered = next;
	}

	/** OAuth sign-ins to subscription vendors; their credentials go into PI's auth.json like the TUI's `/login`. */
	subscriptionLogins(onChange: () => void): SubscriptionLogins {
		this.subscriptions ??= new SubscriptionLogins({ runtime: this.modelRuntime, deviceId: () => this.settings().getOrCreateDeviceId(), onChange, accounts: this.accounts });
		return this.subscriptions;
	}

	/** Live plan allowance of a signed-in subscription vendor (the current account). */
	subscriptionQuota(provider: string): ReturnType<typeof readQuota> {
		return readQuota(this.modelRuntime, provider);
	}

	/** Whether a stored account of this vendor has nothing left in any reported window; unknown is "not spent". */
	async accountSpent(provider: string, id: string): Promise<boolean> {
		const credential = await this.accounts.credentialOf(provider, id);
		const token = tokenOf(credential as { type?: string; access?: string; key?: string } | undefined);
		if (!token) return false;
		const quota = await readQuotaWithToken(provider, token);
		return quota.supported && !quota.error && quota.windows.length > 0 && quota.windows.some((w) => w.usedPercent >= 100);
	}

	/** True when the provider the chat is on may switch to another signed-in account after a spent-plan error. */
	async canFailover(provider: string): Promise<boolean> {
		const all = await this.accounts.accounts(provider);
		return all.length > 1 && all.some((a) => a.current);
	}

	/** Moves to the next account of `provider` that still has room; undefined when there is none. */
	failover(provider: string, onChange: () => void): Promise<SubscriptionAccount | undefined> {
		return this.subscriptionLogins(onChange).failover(provider, (a) => this.accountSpent(provider, a.id));
	}

	/** The host's way in, once it exists: its `gatewaysChanged`, so a switch reaches every client. */
	onAccountsChanged(fn: () => void): void {
		this.accountsChanged = fn;
	}

	/** {@link failover}, but only for a vendor with more than one sign-in. */
	private async failoverIfSeveral(provider: string, onChange: () => void): Promise<SubscriptionAccount | undefined> {
		if (!(await this.canFailover(provider))) return undefined;
		return this.failover(provider, onChange);
	}

	/** Cancels sign-ins still waiting for the browser. */
	disposeSubscriptions(): void {
		this.subscriptions?.dispose();
	}

	// ---------- host-level settings ----------

	private settings(): SettingsManager {
		this.settingsManager ??= SettingsManager.create(this.cwd, this.agentDir);
		return this.settingsManager;
	}

	autoCompaction(): boolean {
		return this.settings().getCompactionEnabled();
	}

	/** Compaction threshold in percent of the context window; the built-in default when unset. */
	compactPercent(): number {
		const set = this.runtime.config.get().compactPercent;
		return set >= 1 ? set : DEFAULT_COMPACT_PERCENT;
	}

	async setAutoCompaction(enabled: boolean): Promise<void> {
		this.settings().setCompactionEnabled(enabled);
		await this.settings().flush();
	}

	// ---------- sessions ----------

	private readonly discovery = new Map<string, { at: number; value: unknown }>();
	private readonly packageInstalls = new PackageInstallLimit();

	/** Forgets what resource discovery found, so the next session sees new or removed skills and packages at once. */
	invalidateDiscovery(): void {
		this.discovery.clear();
	}

	/**
	 * Opening a chat builds a loader that scans packages and every skill folder (~150 ms on a warm disk), and each switch,
	 * fork and resend does it again for the same folders. For the loader's first `reload()` only, the two pure scans
	 * (package resolution, skill loading) are answered from a short-lived shared copy; later reloads of that loader
	 * (`refreshTools`) use PI's own code again. Anything unexpected in PI's internals just leaves the loader untouched.
	 */
	private withDiscoveryCache(loader: DefaultResourceLoader, cwd: string): () => void {
		const l = loader as unknown as {
			packageManager?: { resolve?: (...a: unknown[]) => Promise<unknown> };
			updateSkillsFromPaths?: (paths: string[], meta: unknown) => void;
			skills?: unknown;
			skillDiagnostics?: unknown;
		};
		const pm = l.packageManager;
		if (typeof pm?.resolve !== "function" || typeof l.updateSkillsFromPaths !== "function") return () => {};
		const fresh = (key: string) => {
			const hit = this.discovery.get(key);
			return hit && Date.now() - hit.at < DISCOVERY_TTL_MS ? hit : undefined;
		};
		const original = pm.resolve.bind(pm);
		// Stays for later reloads too: they install missing packages just the same.
		const resolve = (...args: unknown[]): Promise<unknown> => (args.length ? original(...args) : this.packageInstalls.run(original));
		const updateSkills = l.updateSkillsFromPaths.bind(loader);
		pm.resolve = (...args: unknown[]) => {
			if (args.length) return resolve(...args);
			const key = `resolve\0${cwd}`;
			const hit = fresh(key);
			if (hit) return hit.value as Promise<unknown>;
			const pending = resolve();
			this.discovery.set(key, { at: Date.now(), value: pending });
			pending.catch(() => this.discovery.delete(key));
			return pending;
		};
		l.updateSkillsFromPaths = (paths, meta) => {
			const key = `skills\0${cwd}\0${JSON.stringify(paths)}`;
			const hit = fresh(key)?.value as { skills: unknown; diagnostics: unknown } | undefined;
			if (hit) {
				l.skills = hit.skills;
				l.skillDiagnostics = hit.diagnostics;
				return;
			}
			updateSkills(paths, meta);
			this.discovery.set(key, { at: Date.now(), value: { skills: l.skills, diagnostics: l.skillDiagnostics } });
		};
		return () => {
			pm.resolve = resolve;
			delete (l as { updateSkillsFromPaths?: unknown }).updateSkillsFromPaths;
		};
	}

	/** One loader per session: its extension runtime is invalidated when that session is disposed or reloaded, so sharing it would break sibling sessions. */
	private async loader(cwd: string, gate: PermissionGate, subagents: SubagentRuntime | undefined, own: InlineExtension[] = []): Promise<DefaultResourceLoader> {
		// Read the current caps first: the tool description states them, and it is built with the extension.
		await subagents?.currentLimits();
		// Warm-up is optional. A stalled extension scan must not hold every new chat indefinitely.
		const warming = this.warming;
		if (warming) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				await Promise.race([warming, new Promise<void>((resolve) => {
					timer = setTimeout(() => {
						if (this.warming === warming) {
							this.warming = undefined;
							this.invalidateDiscovery();
						}
						resolve();
					}, 10_000);
				})]);
			} finally {
				clearTimeout(timer);
			}
		}
		const scene = await this.runtime.plugins.toolScene(cwd).catch((): ToolScene => "full");
		const harness = new Harness({ gate, scene, subagentTool: SUBAGENT_TOOL, metricsFile: join(this.runtime.dataDir, "runtimes", "pi", "harness-metrics.jsonl") });
		const loader = new DefaultResourceLoader({
			cwd,
			agentDir: this.agentDir,
			// PI's own built-ins (MCP client, codemode, tool search) come first, as in the TUI.
			// The harness goes before the permission gate: a read-guard refusal must not follow an approval the user already gave.
			extensionFactories: [
				...builtInExtensions,
				oversizedImageGuard as never,
				this.runtime.dynamicExtension({ deferTools: scene === "coding" }),
				pluginBuilderExtension(this.runtime.plugins),
				harness.extension(),
				gate.extension(),
				...(subagents ? [subagents.extension()] : []),
				...own,
			],
			// The app has its own `subagent` tool; the pi-subagents package would register a second one under the same name.
			extensionsOverride: (base) => ({ ...base, extensions: base.extensions.filter((x) => !/pi-subagents/i.test(`${x.path} ${x.resolvedPath}`)) }),
		});
		const restore = this.withDiscoveryCache(loader, cwd);
		try {
			await loader.reload();
		} finally {
			restore();
		}
		return loader;
	}

	/**
	 * Runner for subagents that use PI. It inherits model and thinking level from the parent chat, read
	 * lazily because the parent session does not exist yet when its subagent runtime is built.
	 */
	subagentRunner(parent: () => RuntimeSession | undefined): ReturnType<typeof createPiRunner> {
		return createPiRunner({
			modelRuntime: this.modelRuntime,
			agentDir: this.agentDir,
			defaultModel: () => {
				const m = this.runtime.plugins.defaultModelFor("subagents");
				return m ? `${m.provider}/${m.id}` : undefined;
			},
			parentModel: () => {
				const s = parent();
				return s instanceof PiRuntimeSession ? s.inherited().model : undefined;
			},
			parentThinking: () => {
				const s = parent();
				return s instanceof PiRuntimeSession ? s.inherited().thinking : undefined;
			},
		});
	}

	create(init: SessionInit): Promise<RuntimeSession> {
		const manager = SessionManager.create(init.cwd);
		// A conversation continued from another runtime becomes real PI history: plain user text and assistant text, no tool traffic.
		for (const m of init.history ?? []) {
			const msg = m as any;
			if (msg.role === "user") {
				const content = typeof msg.content === "string" ? msg.content : (msg.content ?? []).filter((b: any) => b.type === "text");
				if (typeof content === "string" ? content.trim() : content.length) manager.appendMessage({ role: "user", content, timestamp: msg.timestamp } as never);
			} else if (msg.role === "assistant") {
				const content = (msg.content ?? []).filter((b: any) => b.type === "text" && String(b.text ?? "").trim());
				if (content.length) manager.appendMessage({ ...msg, content, stopReason: "stop" } as never);
			}
		}
		return this.attach(manager, init);
	}

	async resume(ref: SessionRef, init: ResumeInit): Promise<RuntimeSession> {
		const forked = this.forks.take(ref.id);
		if (forked) {
			return this.attach(forked, init);
		}
		if (!ref.path) throw new AppError("sessionNotFound", { id: ref.id });
		return this.attach(SessionManager.open(ref.path), init);
	}

	private async attach(sessionManager: SessionManager, init: ResumeInit): Promise<PiRuntimeSession> {
		const cwd = sessionManager.getCwd();
		const { permission: gate, ui: bridge, subagents, hooks } = init;
		const settingsManager = SettingsManager.create(cwd, this.agentDir);
		// PI auto-resize needs Photon WASM. A failed load drops every picture with
		// "Image omitted: could not be resized". The web UI already shrinks attachments.
		skipPiImageAutoResize(settingsManager);
		raiseRetryBudget(settingsManager);
		const sessionId = sessionManager.getSessionId();
		const policy = await init.policy?.(sessionId).catch(() => undefined);
		// Built before the session (its extension goes into the loader); the session binds itself to it.
		const freehand = new FreehandController({ file: join(this.runtime.dataDir, "runtimes", "pi", sessionId, "context.md") });
		// The model edits that file with its file tools; while FreeHand is on (the session keeps gate.contextFile in step) no approval is asked.
		const { session } = await createAgentSession({
			cwd,
			agentDir: this.agentDir,
			modelRuntime: this.modelRuntime,
			sessionManager,
			settingsManager,
			resourceLoader: await this.loader(cwd, gate, subagents, [freehand.extension()]),
		});
		const adapter = new PiRuntimeSession({
			session,
			modelRuntime: this.modelRuntime,
			gate,
			hooks,
			notifyError: (message) => bridge.context().notify(message, "error"),
			keepFork: (manager) => this.forks.keep(session.sessionId, manager),
			onDispose: () => this.forks.dropFrom(session.sessionId),
			settingsManager,
			autoCompaction: policy?.autoCompaction,
			compactPercent: policy?.compactPercent ?? this.compactPercent(),
			freehand,
			// Only when the vendor really has more than one sign-in: a single account has nowhere to fail over to.
			failover: (provider) => this.failoverIfSeveral(provider, () => this.accountsChanged()),
		});
		// The threshold is a share of this model's window, so it is set after the session knows its model.
		adapter.syncCompaction();
		hooks?.created?.(adapter);
		subagents?.restore(session.messages);
		gate.ask = (prompt, signal) => bridge.askPermission(prompt, signal);
		gate.onModeChange = (mode) => {
			bridge.auto = mode === "auto";
			if (bridge.auto) bridge.autoResolvePending();
			adapter.onPermissionMode(mode);
		};
		await session.bindExtensions({
			uiContext: bridge.context(),
			mode: "rpc",
			onError: (err) => bridge.context().notify(encodeError(new AppError("extensionError", { error: String(err.error) })), "error"),
		});
		return adapter;
	}

	// ---------- native storage ----------

	private listing: Promise<NativeSessionInfo[]> | undefined;

	/** Concurrent callers share one directory scan: every run start/settle asks for the list, and each scan parses every session file. */
	listNative(opts?: { since?: number; match?: (cwd: string) => boolean; keep?: ReadonlySet<string> }): Promise<NativeSessionInfo[]> {
		// Narrowed scans are cheap (cached) and differ per caller, so only the full listing is shared.
		if (opts && (opts.since !== undefined || opts.match)) return this.scanNative(opts);
		this.listing ??= this.scanNative(opts).finally(() => {
			this.listing = undefined;
		});
		return this.listing;
	}

	private scanner: SessionScanner | undefined;

	private get sessionScanner(): SessionScanner {
		this.scanner ??= new SessionScanner(join(this.agentDir, "sessions"), join(this.runtime.dataDir, "cache", "pi-session-scan.json"));
		return this.scanner;
	}

	private async scanNative(opts?: { since?: number; match?: (cwd: string) => boolean; keep?: ReadonlySet<string> }): Promise<NativeSessionInfo[]> {
		return this.sessionScanner.scan(opts);
	}

	findPath(id: string): Promise<string | undefined> {
		return this.sessionScanner.findPath(id);
	}

	listPaths(): Promise<string[]> {
		return this.sessionScanner.listPaths();
	}

	async deleteNative(ref: SessionRef): Promise<void> {
		if (ref.path?.endsWith(".jsonl")) await rm(ref.path, { force: true });
	}

	/** Writes the transcript at `path` again for `cwd`. A move keeps the session id and removes the old file; a copy gets a new one. */
	async transferNative(opts: { id: string; path: string; cwd: string; move: boolean }): Promise<{ id: string; path: string }> {
		const manager = SessionManager.forkFrom(opts.path, opts.cwd, undefined, opts.move ? { id: opts.id } : undefined);
		const path = manager.getSessionFile();
		if (!path) throw new AppError("sessionNotFound", { id: opts.id });
		const id = manager.getSessionId();
		if (opts.move) {
			await rm(opts.path, { force: true });
		} else {
			// The FreeHand context file lives beside the chat under its id.
			const own = join(this.runtime.dataDir, "runtimes", "pi", opts.id);
			if (existsSync(own)) await cp(own, join(this.runtime.dataDir, "runtimes", "pi", id), { recursive: true });
		}
		return { id, path };
	}

	private usageIndex: UsageIndex | undefined;

	async collectUsage(days: number, extra: Parameters<UsageIndex["collect"]>[3] = []): Promise<UsageStats> {
		// PI's own listAll() parses every transcript just to name the files; the folder listing is enough, and the index reads only what changed.
		this.usageIndex ??= new UsageIndex(join(this.runtime.dataDir, "cache", "pi-usage.json"));
		return this.usageIndex.collect(await this.sessionScanner.listPaths(), Number.isInteger(days) && days > 0 ? days : 0, new Date(), extra);
	}
}
