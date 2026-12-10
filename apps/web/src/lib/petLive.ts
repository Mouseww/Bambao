// The pet window's link to the server-side pet plugin: live state over a plugin stream, commands over plugin RPC.
// The plugin (plugins/pet) is her brain: it follows the agent, keeps the user model and looks after the device.
import type { ServerFrame } from "@bambao/protocol";
import { useEffect, useState } from "react";
import type { BambaoClient } from "./client.ts";

export const PET_PLUGIN = "pet";
const TOPIC = "live";

export interface PetBubble {
	id: string;
	text: string;
	mood: string;
	at: number;
}
export interface PetApproval {
	id: string;
	tool: string;
	level: "act" | "danger";
	summary: string;
	detail: string;
	at: number;
	expires: number;
}
export interface PetAlert {
	id: string;
	at: number;
	key: string;
	text: string;
	choices?: { label: string; prompt: string }[];
}
export interface PetJob {
	id: string;
	prompt: string;
	status: "running" | "done" | "error" | "aborted";
	text: string;
	at: number;
	sessionId?: string;
	choices?: string[];
}
export interface PetLive {
	name: string;
	state: string;
	tool: string;
	bubble: PetBubble | null;
	tasks: { content: string; status: "pending" | "in_progress" | "completed" }[];
	focus: { until: number; total: number } | null;
	approvals: PetApproval[];
	alerts: PetAlert[];
	jobs: PetJob[];
	action: { id: string; name: string; at: number } | null;
	device: { cpu: number; memPct: number; at: number } | null;
	jarvis: boolean;
	/** How she talks and listens (absent from an older server). */
	voice?: { tts: "off" | "system" | "api" | "edge" | "local"; ttsVoice: string; wake: boolean; wakeWord: string };
	now: number;
}

export function petCall<T = unknown>(client: BambaoClient | null | undefined, method: string, params: Record<string, unknown> = {}): Promise<T> {
	if (!client) return Promise.reject(new Error("offline"));
	return client.rpc("plugin.call", { plugin: PET_PLUGIN, method, params }) as Promise<T>;
}

/** The pet's live state, kept current while `client` is connected. Null until the first message (or if the plugin is off). */
export function usePetLive(client: BambaoClient | null): PetLive | null {
	const [live, setLive] = useState<PetLive | null>(null);
	useEffect(() => {
		if (!client) return;
		let dead = false;
		const off = client.onFrame((f: ServerFrame) => {
			if (f.type === "plugin.event" && f.plugin === PET_PLUGIN && f.topic === TOPIC) setLive(f.data as PetLive);
		});
		const unwatch = client.watch(PET_PLUGIN, TOPIC);
		const first = () => void petCall<{ live: PetLive }>(client, "state").then((r) => !dead && setLive(r.live)).catch(() => undefined);
		first();
		const offState = client.onState((s) => s === "open" && first());
		return () => {
			dead = true;
			off();
			offState();
			unwatch();
		};
	}, [client]);
	return live;
}
