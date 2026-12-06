// The notification bell's feed (BamBao.Center). Announcements are public, so this works signed out; personal messages
// join in once signed in. Read state of announcements stays on this device, personal ones are marked on the server.
// Polling is light and silent: an unreachable server just leaves the last list in place.
import type { CenterNotice } from "@bambao/protocol";
import { useEffect } from "react";
import { create } from "zustand";
import { toast, useStore } from "./store.ts";

const READ_KEY = "bambao.noticesRead";
const POLL_MS = 60_000;

function loadRead(): Set<string> {
	try {
		return new Set(JSON.parse(localStorage.getItem(READ_KEY) ?? "[]") as string[]);
	} catch {
		return new Set();
	}
}

interface NoticeStore {
	items: CenterNotice[];
	/** Announcement ids read on this device. */
	read: Set<string>;
	loaded: boolean;
}

export const useNotices = create<NoticeStore>(() => ({ items: [], read: loadRead(), loaded: false }));

export const isUnread = (n: CenterNotice, read: Set<string>): boolean => (n.source === "personal" ? n.read !== true : !read.has(n.id));

export function useUnreadCount(): number {
	return useNotices((s) => s.items.filter((n) => isUnread(n, s.read)).length);
}

function saveRead(read: Set<string>): void {
	try {
		// Bounded so it cannot grow for ever; announcements are few and old ones expire.
		localStorage.setItem(READ_KEY, JSON.stringify([...read].slice(-200)));
	} catch {
		// Storage unavailable: they show as unread again next time, which is harmless.
	}
}

export async function refreshNotices(): Promise<void> {
	const client = useStore.getState().client;
	if (!client) return;
	try {
		const { items } = await client.rpc("center.notifications", {});
		const prev = useNotices.getState();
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
	saveRead(next);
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
