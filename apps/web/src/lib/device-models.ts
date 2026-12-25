/**
 * Model picker helpers for models that run on another device of the same account (docs/own-device-models-phase2.md, section 3).
 * A device model carries `device` and `credential`; everything else is a local model.
 */
import type { ModelInfo, ModelRef } from "@bambao/protocol";

export interface ModelGroup {
	/** Group key: the provider id (a device provider is `device:<id>`, so one group per device). */
	key: string;
	provider: string;
	/** Set for a device group: its title is the device name plus an online dot. */
	device?: { id: string; name: string; online: boolean };
	models: ModelInfo[];
}

/**
 * Groups the picker's models: local providers first in list order, then one group per online device. Offline devices'
 * models are left out. `searchText` gives a model's local search text; the device name is matched as well.
 */
export function groupModels(models: readonly ModelInfo[], query: string, searchText: (m: ModelInfo) => string): ModelGroup[] {
	const q = query.toLowerCase();
	const local = new Map<string, ModelGroup>();
	const devices = new Map<string, ModelGroup>();
	for (const m of models) {
		if (m.device && !m.device.online) continue;
		const text = `${searchText(m)} ${m.device?.name ?? ""}`.toLowerCase();
		if (!text.includes(q)) continue;
		const target = m.device ? devices : local;
		const prev = target.get(m.provider);
		target.set(m.provider, prev ? { ...prev, models: [...prev.models, m] } : { key: m.provider, provider: m.provider, ...(m.device ? { device: m.device } : {}), models: [m] });
	}
	return [...local.values(), ...devices.values()];
}

/** Message key of the small right-side text on a device model row, or null for a local model. */
export function credentialKey(m: ModelInfo): "deviceApiKey" | "deviceSubscription" | null {
	if (!m.device) return null;
	if (m.credential === "subscription") return "deviceSubscription";
	if (m.credential === "apiKey") return "deviceApiKey";
	return null;
}

/** Device name shown as a tag beside the model chip when the current model runs on a device, online or not. */
export function deviceTag(current: ModelRef | null | undefined, models: readonly ModelInfo[]): string | null {
	if (!current) return null;
	const info = models.find((m) => m.provider === current.provider && m.id === current.id);
	return info?.device?.name ?? null;
}

/**
 * Whether a `devices.changed` frame should refresh the model list: device models exist only for PI and Claude Code, so
 * only the new-chat page (no open session) or such an open session needs it. Serving changes send these often.
 */
export function refreshModelsOnDevicesChanged(open: { runtime?: string } | null | undefined): boolean {
	const runtime = open?.runtime ?? "pi";
	return runtime === "pi" || runtime === "claude-code";
}
