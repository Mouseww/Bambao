// The devices signed in to the same Bambao account ("我的设备"), and which of them this machine is running for.
// Read with devices.list; the server pushes {type:"devices.changed"} whenever any of it changes and the list is read again.
// Kept free of the main store so the parts below can be tested without a browser.
import type { DevicesState, ServingInfo } from "@bambao/protocol";
import { useEffect, useState } from "react";
import { create } from "zustand";
import type { BambaoClient } from "./client.ts";

/** Only the client's rpc is used, so tests can hand in a fake. */
export type DevicesClient = Pick<BambaoClient, "rpc">;

interface DevicesStore {
	/** null until the first answer arrives, or when this client may not read the list (a shared guest). */
	state: DevicesState | null;
	/** The last failure to read the list, cleared by the next success. */
	error: string | null;
}

export const useDevices = create<DevicesStore>(() => ({ state: null, error: null }));

// Each read gets a number; an answer that arrives after a newer read was started is dropped, so a slow reply never
// overwrites a fresher one.
let latest = 0;

/** Reads the list again. Quiet: a failure is kept for the settings page to show, never toasted. */
export async function loadDevices(client: DevicesClient | null | undefined): Promise<void> {
	if (!client) return;
	const seq = ++latest;
	try {
		const state = await client.rpc("devices.list", {});
		if (seq === latest) useDevices.setState({ state, error: null });
	} catch (err) {
		if (seq === latest) useDevices.setState({ error: err instanceof Error ? err.message : String(err) });
	}
}

/** Handles a pushed frame; true when it was the devices one. */
export function handleDevicesFrame(frame: { type: string }, client: DevicesClient | null | undefined): boolean {
	if (frame.type !== "devices.changed") return false;
	void loadDevices(client);
	return true;
}

/** Turns a timestamp (ms or ISO text) into ms; NaN when it cannot be read. */
function toMs(at: string | number | null | undefined): number {
	if (at === null || at === undefined || at === "") return Number.NaN;
	return typeof at === "number" ? at : new Date(at).getTime();
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago a device was last seen, as a message key and its values. */
export type LastSeen = { key: "seenOnline" } | { key: "seenNever" } | { key: "seenJustNow" } | { key: "seenMinutes" | "seenHours" | "seenDays"; n: number } | { key: "seenYesterday" } | { key: "seenDate"; date: string };

export function lastSeen(online: boolean, at: string | number | null | undefined, now: number, lang: "zh" | "en"): LastSeen {
	if (online) return { key: "seenOnline" };
	const ms = toMs(at);
	if (Number.isNaN(ms)) return { key: "seenNever" };
	const diff = Math.max(0, now - ms);
	if (diff < MINUTE) return { key: "seenJustNow" };
	if (diff < HOUR) return { key: "seenMinutes", n: Math.floor(diff / MINUTE) };
	if (diff < DAY) return { key: "seenHours", n: Math.floor(diff / HOUR) };
	const days = Math.floor(diff / DAY);
	if (days === 1) return { key: "seenYesterday" };
	if (days < 30) return { key: "seenDays", n: days };
	return { key: "seenDate", date: new Date(ms).toLocaleDateString(lang === "zh" ? "zh" : "en") };
}

/** How long this machine has been running for a device, as a message key and its values. */
export type Elapsed = { key: "ranUnderMinute" } | { key: "ranMinutes"; n: number } | { key: "ranHours"; h: number } | { key: "ranHoursMinutes"; h: number; m: number };

export function elapsed(since: string | number | null | undefined, now: number): Elapsed {
	const ms = toMs(since);
	const diff = Number.isNaN(ms) ? 0 : Math.max(0, now - ms);
	if (diff < MINUTE) return { key: "ranUnderMinute" };
	if (diff < HOUR) return { key: "ranMinutes", n: Math.floor(diff / MINUTE) };
	const h = Math.floor(diff / HOUR);
	const m = Math.floor((diff % HOUR) / MINUTE);
	return m === 0 ? { key: "ranHours", h } : { key: "ranHoursMinutes", h, m };
}

/** A served device's name, or the start of its id when the Center has no name for it. */
export function servingName(s: Pick<ServingInfo, "deviceId" | "deviceName">): string {
	return s.deviceName || s.deviceId.slice(0, 8);
}

/** "未开放" is only worth saying about a device that is online; an offline one cannot be used either way. */
export function showsNotOpen(d: { online: boolean; open: boolean }): boolean {
	return d.online && !d.open;
}

/** The title bar pill: the device's name when there is one, the count when there are more; null hides the pill. */
export type PillLabel = { key: "servingOne"; name: string } | { key: "servingMany"; n: number };

export function pillLabel(serving: readonly ServingInfo[] | null | undefined): PillLabel | null {
	if (!serving || serving.length === 0) return null;
	const ids = new Set(serving.map((s) => s.deviceId));
	const first = serving[0];
	if (ids.size === 1) return { key: "servingOne", name: first ? servingName(first) : "" };
	return { key: "servingMany", n: ids.size };
}

/** The current time, ticking every `ms` so "已运行 12 分钟" and "3 小时前在线" stay current while shown. */
export function useNow(ms = 30_000): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), ms);
		return () => clearInterval(id);
	}, [ms]);
	return now;
}
