// The last model list of each device, kept in the data directory (device-models.json), so A registers the device
// providers at start before any device answers and a restarted A still finds the model a session was using.
import { createJsonStore, type JsonStore } from "@bambao/plugin-sdk";
import type { DeviceModel } from "./pi-wire.ts";

export interface CachedDeviceModels {
	name: string;
	piVersion: string;
	models: DeviceModel[];
	/** Epoch ms of the list. */
	at: number;
}

export type DeviceModelsFile = Record<string, CachedDeviceModels>;

function isEntry(v: unknown): v is CachedDeviceModels {
	const e = v as Partial<CachedDeviceModels> | null;
	return !!e && typeof e === "object" && typeof e.name === "string" && typeof e.piVersion === "string" && Array.isArray(e.models) && typeof e.at === "number";
}

export class DeviceModelsCache {
	private readonly store: JsonStore<DeviceModelsFile>;

	constructor(file: string) {
		this.store = createJsonStore<DeviceModelsFile>(file, () => ({}));
	}

	/** Every well-formed entry; anything else in the file is ignored. */
	async read(): Promise<DeviceModelsFile> {
		let raw: unknown;
		try {
			raw = await this.store.read();
		} catch {
			return {};
		}
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
		const out: DeviceModelsFile = {};
		for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) if (isEntry(entry)) out[id] = entry;
		return out;
	}

	async put(deviceId: string, entry: CachedDeviceModels): Promise<void> {
		await this.store.update((cur) => ({ ...cur, [deviceId]: entry }));
	}

	async remove(deviceId: string): Promise<void> {
		await this.store.update((cur) => {
			if (!(deviceId in cur)) return cur;
			const { [deviceId]: _gone, ...rest } = cur;
			return rest;
		});
	}
}
