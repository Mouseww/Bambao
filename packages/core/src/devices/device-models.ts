// Which PI models A's other devices offer (docs/own-device-models-phase2.md §2): asks each online, open device for
// `pi.models` when it comes up, changes, handshakes again or every 10 minutes, keeps the last list (also on disk),
// and hands the whole set to the PI runtime as one provider per device. Free of the PI packages.
import type { DeviceStatus, DeviceProviderSpec } from "./pi-provider.ts";
import type { CachedDeviceModels, DeviceModelsFile } from "./device-models-cache.ts";
import type { HubEvent, PeerDevice } from "./device-hub.ts";
import type { RequestOptions } from "./peer-rpc.ts";
import { type DeviceModel, majorOf, parseDeviceModel, PI_MODELS_METHOD, type PiModelsResult } from "./pi-wire.ts";

export const DEVICE_MODELS_REFRESH_MS = 10 * 60_000;
/** A failed ask of an online, open device is tried once more after this long. */
export const DEVICE_MODELS_RETRY_MS = 5000;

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
	apply: (specs: DeviceProviderSpec[]) => void | Promise<void>;
	/** The set of device models changed (the clients refresh their model lists). */
	onChanged: () => void;
	refreshMs?: number;
	retryMs?: number;
	log?: (msg: string) => void;
}

/** A device's `pi.models` answer, with anything malformed left out; undefined when it is not one at all. */
export function parseModelsResult(raw: unknown): PiModelsResult | undefined {
	const r = raw as Record<string, unknown> | null;
	if (!r || typeof r !== "object" || typeof r.piVersion !== "string" || !Array.isArray(r.models)) return undefined;
	return { piVersion: r.piVersion, models: r.models.map(parseDeviceModel).filter((m): m is DeviceModel => !!m) };
}

export class DeviceModels {
	private readonly opts: DeviceModelsOptions;
	private readonly entries = new Map<string, CachedDeviceModels>();
	/** Device id -> its presence ("name|online|open") when last looked at. */
	private readonly seen = new Map<string, string>();
	/** Device id -> the E2E session count when its list was last asked for. */
	private readonly askedAt = new Map<string, number>();
	private readonly inflight = new Set<string>();
	/** Asked again while an ask was running: ask once more when it ends. */
	private readonly dirty = new Set<string>();
	/** Revoked in this process: never asked again nor brought back by an answer already on the way. */
	private readonly revoked = new Set<string>();
	/** Devices whose version mismatch was logged already (once per process). */
	private readonly mismatchLogged = new Set<string>();
	private readonly retries = new Map<string, ReturnType<typeof setTimeout>>();
	private unsubscribe: (() => void) | undefined;
	private timer: ReturnType<typeof setInterval> | undefined;
	private lastApplied = "";
	private stopped = false;

	constructor(opts: DeviceModelsOptions) {
		this.opts = opts;
	}

	/** Registers the cached lists first (so sessions find their models at once), then follows the devices. */
	async start(): Promise<void> {
		const cached = await this.opts.cache.read();
		for (const [id, entry] of Object.entries(cached)) {
			// Another major version stays registered (sessions keep their model); its requests fail with a version error.
			this.entries.set(id, entry);
			if (!this.compatible(entry.piVersion)) this.logMismatch(id, entry.piVersion);
		}
		await this.apply(false);
		this.unsubscribe = this.opts.hub.subscribe((e) => this.onHub(e));
		this.timer = setInterval(() => this.refreshAll(), this.opts.refreshMs ?? DEVICE_MODELS_REFRESH_MS);
		this.timer.unref?.();
		this.check();
	}

	stop(): void {
		this.stopped = true;
		this.unsubscribe?.();
		this.unsubscribe = undefined;
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
		for (const t of this.retries.values()) clearTimeout(t);
		this.retries.clear();
	}

	/** The models of every known device, as last heard. */
	specs(): DeviceProviderSpec[] {
		return [...this.entries].map(([deviceId, e]) => ({ deviceId, name: e.name, models: e.models, ...(this.compatible(e.piVersion) ? {} : { incompatible: true }) }));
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

	/** Asks one device for its models now (also the periodic refresh); asked while running, it asks again after. */
	async refresh(deviceId: string): Promise<void> {
		return this.ask(deviceId, false);
	}

	private async ask(deviceId: string, isRetry: boolean): Promise<void> {
		if (this.stopped || this.revoked.has(deviceId)) return;
		if (this.inflight.has(deviceId)) return void this.dirty.add(deviceId);
		this.inflight.add(deviceId);
		try {
			await this.fetch(deviceId, isRetry);
		} finally {
			this.inflight.delete(deviceId);
			if (this.dirty.delete(deviceId)) void this.ask(deviceId, false);
		}
	}

	private async fetch(deviceId: string, isRetry: boolean): Promise<void> {
		let raw: unknown;
		try {
			raw = await this.opts.hub.request(deviceId, PI_MODELS_METHOD, {});
		} catch (err) {
			// The device keeps its last list; requests to it report what is wrong.
			this.askedAt.set(deviceId, this.opts.hub.peerEpoch(deviceId));
			this.opts.log?.(`[devices] could not read the models of ${deviceId}: ${err instanceof Error ? err.message : String(err)}`);
			if (!isRetry) this.scheduleRetry(deviceId);
			return;
		}
		this.askedAt.set(deviceId, this.opts.hub.peerEpoch(deviceId));
		if (this.stopped || this.revoked.has(deviceId)) return;
		const result = parseModelsResult(raw);
		if (!result) return this.opts.log?.(`[devices] ${deviceId} sent no model list`);
		const current = this.entries.get(deviceId);
		let entry: CachedDeviceModels;
		if (!this.compatible(result.piVersion)) {
			this.logMismatch(deviceId, result.piVersion);
			// Keep what is registered (marked incompatible by its version); a device never seen is not registered.
			if (!current) return;
			entry = { ...current, piVersion: result.piVersion };
		} else {
			const name = this.opts.hub.peerDevices().find((p) => p.id === deviceId)?.name || current?.name || deviceId;
			entry = { name, piVersion: result.piVersion, models: result.models, at: Date.now() };
		}
		this.entries.set(deviceId, entry);
		try {
			const changed = await this.apply(true);
			if (changed && !this.revoked.has(deviceId) && !this.stopped) await this.opts.cache.put(deviceId, entry);
		} catch (err) {
			this.opts.log?.(`[devices] could not register the models of ${deviceId}: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	/** One more ask shortly, for a device that should have answered (online and open). */
	private scheduleRetry(deviceId: string): void {
		if (this.stopped || this.retries.has(deviceId) || this.status(deviceId) !== "ready") return;
		const t = setTimeout(() => {
			this.retries.delete(deviceId);
			void this.ask(deviceId, true);
		}, this.opts.retryMs ?? DEVICE_MODELS_RETRY_MS);
		t.unref?.();
		this.retries.set(deviceId, t);
	}

	private compatible(piVersion: string): boolean {
		return majorOf(piVersion) === majorOf(this.opts.piVersion);
	}

	private logMismatch(deviceId: string, piVersion: string): void {
		if (this.mismatchLogged.has(deviceId)) return;
		this.mismatchLogged.add(deviceId);
		this.opts.log?.(`[devices] not using the models of ${deviceId}: its PI is ${piVersion}, this one is ${this.opts.piVersion}; requests to it fail until both are updated`);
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

	/** A revoked device leaves the registry and the cache, for good. */
	private async forget(deviceId: string): Promise<void> {
		this.revoked.add(deviceId);
		this.seen.delete(deviceId);
		this.askedAt.delete(deviceId);
		this.dirty.delete(deviceId);
		const retry = this.retries.get(deviceId);
		if (retry) clearTimeout(retry);
		this.retries.delete(deviceId);
		if (!this.entries.delete(deviceId)) return;
		try {
			await this.apply(true);
			await this.opts.cache.remove(deviceId);
		} catch (err) {
			this.opts.log?.(`[devices] could not update device-models.json: ${String(err)}`);
		}
	}

	/** Hands the current set to the runtime when it changed; true when it did. Remembered only once it succeeded. */
	private async apply(notify: boolean): Promise<boolean> {
		if (this.stopped) return false;
		const specs = this.specs();
		const key = JSON.stringify(specs);
		if (key === this.lastApplied) return false;
		await this.opts.apply(specs);
		this.lastApplied = key;
		if (notify) this.opts.onChanged();
		return true;
	}
}
