// The notification bell's feed (BamBao.Center). Announcements are public, so this works signed out; personal messages
// join in once signed in. Read state of announcements stays on this device, personal ones are marked on the server.
// Polling is light and silent: an unreachable server just leaves the last list in place.
import type { CenterNotice } from "@bambao/protocol";
import { useEffect } from "react";
import { create } from "zustand";
import { toast, useStore } from "./store.ts";

const READ_KEY = "bambao.noticesRead";
const DISMISS_KEY = "bambao.noticesDismissed";
const POLL_MS = 60_000;

function loadSet(key: string): Set<string> {
	try {
		return new Set(JSON.parse(localStorage.getItem(key) ?? "[]") as string[]);
	} catch {
		return new Set();
	}
}

function saveSet(key: string, set: Set<string>): void {
	try {
		// Bounded so it cannot grow for ever; announcements are few and old ones expire.
		localStorage.setItem(key, JSON.stringify([...set].slice(-200)));
	} catch {
		// Storage unavailable: they come back next time, which is harmless.
	}
}

interface NoticeStore {
	items: CenterNotice[];
	/** Announcement ids read on this device. */
	read: Set<string>;
	/** Announcement ids deleted (hidden) on this device. */
	dismissed: Set<string>;
	loaded: boolean;
}

export const useNotices = create<NoticeStore>(() => ({ items: [], read: loadSet(READ_KEY), dismissed: loadSet(DISMISS_KEY), loaded: false }));

export const isUnread = (n: CenterNotice, read: Set<string>): boolean => (n.source === "personal" ? n.read !== true : !read.has(n.id));

export function useUnreadCount(): number {
	return useNotices((s) => s.items.filter((n) => isUnread(n, s.read)).length);
}

export async function refreshNotices(): Promise<void> {
	const client = useStore.getState().client;
	if (!client) return;
	try {
		const { items: all } = await client.rpc("center.notifications", {});
		const prev = useNotices.getState();
			const items = all.filter((n) => n.source !== "announcement" || !prev.dismissed.has(n.id));
		if (prev.loaded) {
			const known = new Set(prev.items.map((n) => n.id));
			// Only a new, critical message interrupts; everything else waits quietly on the bell.
			for (const n of items) if (!known.has(n.id) && n.level === "critical" && isUnread(n, prev.read)) toast(n.title, "error");
		}
		useNotices.setState({ items, loaded: true });
	} catch {
		// Offline: keep what we have.
	}
}

export async function markNoticesRead(ids?: string[]): Promise<void> {
	const { items, read } = useNotices.getState();
	const targets = items.filter((n) => isUnread(n, read) && (!ids || ids.includes(n.id)));
	if (!targets.length) return;
	const next = new Set(read);
	for (const n of targets) if (n.source === "announcement") next.add(n.id);
	saveSet(READ_KEY, next);
	const personal = targets.filter((n) => n.source === "personal").map((n) => n.id);
	useNotices.setState({ read: next, items: items.map((n) => (personal.includes(n.id) ? { ...n, read: true } : n)) });
	if (!personal.length) return;
	const client = useStore.getState().client;
	try {
		await client?.rpc("center.notificationsRead", ids ? { ids: personal } : { all: true });
	} catch {
		await refreshNotices();
	}
}

/** Removes notices from the bell. Personal ones are deleted on the server; announcements are public, so they are hidden on this device. */
export async function deleteNotices(ids?: string[]): Promise<void> {
	const { items, dismissed } = useNotices.getState();
	const targets = items.filter((n) => !ids || ids.includes(n.id));
	if (!targets.length) return;
	const nextDismissed = new Set(dismissed);
	for (const n of targets) if (n.source === "announcement") nextDismissed.add(n.id);
	saveSet(DISMISS_KEY, nextDismissed);
	const gone = new Set(targets.map((n) => n.id));
	useNotices.setState({ dismissed: nextDismissed, items: items.filter((n) => !gone.has(n.id)) });
	const personal = targets.filter((n) => n.source === "personal").map((n) => n.id);
	if (!personal.length) return;
	try {
		await useStore.getState().client?.rpc("center.notificationsDelete", { ids: personal });
	} catch {
		toast(/^zh/i.test(navigator.language) ? "删除失败" : "Could not delete", "error");
	}
	await refreshNotices();
}

/** Polls while the window is visible and refreshes the moment it regains focus. */
export function useNoticePolling(): void {
	const client = useStore((s) => s.client);
	useEffect(() => {
		if (!client) return;
		void refreshNotices();
		const tick = () => document.visibilityState === "visible" && void refreshNotices();
		const timer = setInterval(tick, POLL_MS);
		document.addEventListener("visibilitychange", tick);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", tick);
		};
	}, [client]);
}
