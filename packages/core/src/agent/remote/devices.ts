// Other machines the user added (from "shared with me"): their address and share token, kept here so a chat on this
// machine can run its agent there. The token is a secret: the file is private to the user and tokens never go back to a
// client (the list a client sees has none).
import { createJsonStore, type JsonStore } from "@bambao/plugin-sdk";
import { AppError, type DeviceCredential, type DeviceInfo, type RuntimeInfo } from "@bambao/protocol";
import { PeerLink, type SocketFactory } from "./link.ts";

interface DeviceFile {
	devices: DeviceCredential[];
}

/** Agent ids from another machine look like `dev:<deviceId>:<agentId>`. */
export const DEVICE_AGENT_PREFIX = "dev:";

export function deviceAgentId(deviceId: string, agentId: string): string {
	return `${DEVICE_AGENT_PREFIX}${deviceId}:${agentId}`;
}

export function parseDeviceAgent(id: string | undefined): { deviceId: string; agentId: string } | undefined {
	if (!id?.startsWith(DEVICE_AGENT_PREFIX)) return undefined;
	const rest = id.slice(DEVICE_AGENT_PREFIX.length);
	const cut = rest.indexOf(":");
	if (cut <= 0 || cut === rest.length - 1) return undefined;
	return { deviceId: rest.slice(0, cut), agentId: rest.slice(cut + 1) };
}

/** What a client may show of a device: never the token. */
export function infoOf(d: DeviceCredential, state: DeviceInfo["state"]): DeviceInfo {
	return { id: d.id, name: d.name, state };
}

export class Devices {
	private readonly store: JsonStore<DeviceFile>;
	private devices: DeviceCredential[] = [];
	private readonly links = new Map<string, { link: PeerLink; key: string }>();
	private readonly factory: SocketFactory | undefined;
	private agentsCache = new Map<string, { at: number; list: RuntimeInfo[] }>();

	constructor(file: string, factory?: SocketFactory) {
		this.store = createJsonStore<DeviceFile>(file, () => ({ devices: [] }));
		this.factory = factory;
	}

	async load(): Promise<void> {
		this.devices = (await this.store.read()).devices;
	}

	list(): DeviceCredential[] {
		return this.devices;
	}

	get(id: string): DeviceCredential | undefined {
		return this.devices.find((d) => d.id === id);
	}

	/** Replaces the whole list (the client owns it); links to devices that changed or went away are dropped. */
	async replace(devices: DeviceCredential[]): Promise<void> {
		const clean = devices.filter((d) => d.id && d.url && d.token).map((d) => ({ id: d.id, name: d.name || d.id, url: d.url, token: d.token }));
		this.devices = clean;
		for (const [id, entry] of this.links) {
			const d = clean.find((x) => x.id === id);
			if (!d || entry.key !== `${d.url}\n${d.token}`) {
				entry.link.close();
				this.links.delete(id);
				this.agentsCache.delete(id);
			}
		}
		await this.store.update(() => ({ devices: clean }));
	}

	/** The link to a device, created on first use. */
	link(id: string): PeerLink {
		const d = this.get(id);
		if (!d) throw new AppError("deviceNotFound");
		const key = `${d.url}\n${d.token}`;
		const have = this.links.get(id);
		if (have && have.key === key) return have.link;
		have?.link.close();
		const link = new PeerLink({ url: d.url, token: d.token }, this.factory);
		this.links.set(id, { link, key });
		return link;
	}

	/** Agents the device can run now. A device that cannot be reached is reported offline, never thrown. */
	async agentsOf(id: string): Promise<{ state: DeviceInfo["state"]; agents: RuntimeInfo[] }> {
		const hit = this.agentsCache.get(id);
		if (hit && Date.now() - hit.at < 10_000) return { state: "online", agents: hit.list };
		try {
			const list = (await this.link(id).rpc("runtime.list", {})).filter((a) => a.health.available && a.kind !== "pi");
			this.agentsCache.set(id, { at: Date.now(), list });
			return { state: "online", agents: list };
		} catch {
			return { state: "offline", agents: [] };
		}
	}

	dispose(): void {
		for (const { link } of this.links.values()) link.close();
		this.links.clear();
	}
}
