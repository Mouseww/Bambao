// Which PI models A's other devices offer (docs/own-device-models-phase2.md §2): asks each online, open device for
// `pi.models` when it comes up, changes, handshakes again or every 10 minutes, keeps the last list (also on disk),
// and hands the whole set to the PI runtime as one provider per device. Free of the PI packages.
import type { DeviceStatus, DeviceProviderSpec } from "./pi-provider.ts";
import type { CachedDeviceModels, DeviceModelsFile } from "./device-models-cache.ts";
import type { HubEvent, PeerDevice } from "./device-hub.ts";
import type { RequestOptions } from "./peer-rpc.ts";
import { type DeviceModel, majorOf, PI_MODELS_METHOD, type PiModelsResult } from "./pi-wire.ts";

export const DEVICE_MODELS_REFRESH_MS = 10 * 60_000;

/** The part of DeviceHub this needs. */
export interface DeviceModelsHub {
	peerDevices(): PeerDevice[];
	peerEpoch(id: string): number;
	subscribe(listener: (e: HubEvent) => void): () => void;
	request(id: string, method: string, params: unknown, options?: RequestOptions): Promise<unknown>;
}

export interface DeviceModelsStore {
	read(): Promise<DeviceModelsFile>;
	put(deviceId: string, entry: CachedDeviceModels): Promise<void>;
	remove(deviceId: string): Promise<void>;
}

export interface DeviceModelsOptions {
	hub: DeviceModelsHub;
	cache: DeviceModelsStore;
	/** This machine's PI version; a device whose PI has another major version is not used. */
	piVersion: string;
	/** Registers exactly these device providers (the PI runtime replaces and drops to match). */
	apply: (specs: DeviceProviderSpec[]) => void;
	/** The set of device models changed (the clients refresh their model lists). */
	onChanged: () => void;
	refreshMs?: number;
	log?: (msg: string) => void;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function parseModel(raw: unknown): DeviceModel | undefined {
	const m = raw as Record<string, unknown> | null;
	if (!m || typeof m !== "object" || typeof m.provider !== "string" || typeof m.id !== "string" || !m.provider || !m.id) return undefined;
	const cost = (m.cost ?? {}) as Record<string, unknown>;
	return {
		provider: m.provider,
		id: m.id,
		name: typeof m.name === "string" && m.name ? m.name : m.id,
		reasoning: m.reasoning === true,
		input: Array.isArray(m.input) ? m.input.filter((i): i is "text" | "image" => i === "text" || i === "image") : ["text"],
		contextWindow: num(m.contextWindow),
		maxTokens: num(m.maxTokens),
		cost: { input: num(cost.input), output: num(cost.output), cacheRead: num(cost.cacheRead), cacheWrite: num(cost.cacheWrite) },
		thinkingLevels: Array.isArray(m.thinkingLevels) ? m.thinkingLevels.filter((l): l is string => typeof l === "string") : [],
		credential: m.credential === "subscription" ? "subscription" : "apiKey",
	};
}

/** A device's `pi.models` answer, with anything malformed left out; undefined when it is not one at all. */
export function parseModelsResult(raw: unknown): PiModelsResult | undefined {
	const r = raw as Record<string, unknown> | null;
	if (!r || typeof r !== "object" || typeof r.piVersion !== "string" || !Array.isArray(r.models)) return undefined;
	return { piVersion: r.piVersion, models: r.models.map(parseModel).filter((m): m is DeviceModel => !!m) };
}

export class DeviceModels {
	private readonly opts: DeviceModelsOptions;
	private readonly entries = new Map<string, CachedDeviceModels>();
	/** Device id -> its presence ("name|online|open") when last looked at. */
	private readonly seen = new Map<string, string>();
	/** Device id -> the E2E session count when its list was last asked for. */
	private readonly askedAt = new Map<string, number>();
	private readonly inflight = new Set<string>();
	private unsubscribe: (() => void) | undefined;
	private timer: ReturnType<typeof setInterval> | undefined;
	private lastApplied = "";

	constructor(opts: DeviceModelsOptions) {
		this.opts = opts;
	}

	/** Registers the cached lists first (so sessions find their models at once), then follows the devices. */
	async start(): Promise<void> {
		const cached = await this.opts.cache.read();
		for (const [id, entry] of Object.entries(cached)) if (majorOf(entry.piVersion) === majorOf(this.opts.piVersion)) this.entries.set(id, entry);
		this.apply(false);
		this.unsubscribe = this.opts.hub.subscribe((e) => this.onHub(e));
		this.timer = setInterval(() => this.refreshAll(), this.opts.refreshMs ?? DEVICE_MODELS_REFRESH_MS);
		this.timer.unref?.();
		this.check();
	}

	stop(): void {
		this.unsubscribe?.();
		this.unsubscribe = undefined;
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
	}

	/** Whether a device can take a request now. */
	status(deviceId: string): DeviceStatus {
		const d = this.opts.hub.peerDevices().find((p) => p.id === deviceId);
		if (!d?.online) return "offline";
		return d.open ? "ready" : "not_open";
	}

	online(deviceId: string): boolean {
		return this.opts.hub.peerDevices().some((p) => p.id === deviceId && p.online);
	}

	/** Asks one device for its models now (also the periodic refresh). */
	async refresh(deviceId: string): Promise<void> {
		if (this.inflight.has(deviceId)) return;
		this.inflight.add(deviceId);
		try {
			const result = parseModelsResult(await this.opts.hub.request(deviceId, PI_MODELS_METHOD, {}));
			this.askedAt.set(deviceId, this.opts.hub.peerEpoch(deviceId));
			if (!result) return this.opts.log?.(`[devices] ${deviceId} sent no model list`);
			if (majorOf(result.piVersion) !== majorOf(this.opts.piVersion)) {
				return this.opts.log?.(`[devices] not using the models of ${deviceId}: its PI is ${result.piVersion}, this one is ${this.opts.piVersion}`);
			}
			const name = this.opts.hub.peerDevices().find((p) => p.id === deviceId)?.name || this.entries.get(deviceId)?.name || deviceId;
			const entry: CachedDeviceModels = { name, piVersion: result.piVersion, models: result.models, at: Date.now() };
			this.entries.set(deviceId, entry);
			if (this.apply(true)) await this.opts.cache.put(deviceId, entry);
		} catch (err) {
			// The device keeps its last list; requests to it report what is wrong.
			this.askedAt.set(deviceId, this.opts.hub.peerEpoch(deviceId));
			this.opts.log?.(`[devices] could not read the models of ${deviceId}: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			this.inflight.delete(deviceId);
		}
	}

	private onHub(e: HubEvent): void {
		if (e.type === "revoked") return void this.forget(e.id);
		this.check();
	}

	/** A device that came up, opened, was renamed or handshook again gets asked for its models. */
	private check(): void {
		for (const d of this.opts.hub.peerDevices()) {
			const key = `${d.name}|${d.online}|${d.open}`;
			const changed = this.seen.get(d.id) !== key;
			this.seen.set(d.id, key);
			if (!d.online || !d.open) continue;
			const rehandshake = this.opts.hub.peerEpoch(d.id) > (this.askedAt.get(d.id) ?? 0);
			if (changed || (rehandshake && this.askedAt.has(d.id))) void this.refresh(d.id);
		}
	}

	private refreshAll(): void {
		for (const d of this.opts.hub.peerDevices()) if (d.online && d.open) void this.refresh(d.id);
	}

	/** A revoked device leaves the registry and the cache. */
	private async forget(deviceId: string): Promise<void> {
		this.seen.delete(deviceId);
		this.askedAt.delete(deviceId);
		if (!this.entries.delete(deviceId)) return;
		this.apply(true);
		try {
			await this.opts.cache.remove(deviceId);
		} catch (err) {
			this.opts.log?.(`[devices] could not update device-models.json: ${String(err)}`);
		}
	}

	/** Hands the current set to the runtime when it changed; true when it did. */
	private apply(notify: boolean): boolean {
		const specs: DeviceProviderSpec[] = [...this.entries].map(([deviceId, e]) => ({ deviceId, name: e.name, models: e.models }));
		const key = JSON.stringify(specs);
		if (key === this.lastApplied) return false;
		this.lastApplied = key;
		this.opts.apply(specs);
		if (notify) this.opts.onChanged();
		return true;
	}
}
