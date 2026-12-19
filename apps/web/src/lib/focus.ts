import { useMemo, useSyncExternalStore } from "react";
import { useCenter } from "./center.ts";
import { useStore } from "./store.ts";

export const layouts = [2, 3, 4, 6] as const;
type Layout = (typeof layouts)[number];
type Focus = { ids: string[]; size: Layout; page: number };
const change = "bambao:focus";
function listen(fn: () => void) {
	window.addEventListener(change, fn);
	window.addEventListener("storage", fn);
	return () => {
		window.removeEventListener(change, fn);
		window.removeEventListener("storage", fn);
	};
}

export function parseFocus(raw: string | null): Focus {
	try {
		const value = JSON.parse(raw ?? "{}");
		const ids = new Set<string>();
		if (Array.isArray(value.ids)) for (const id of value.ids) if (typeof id === "string" && id) ids.add(id);
		const size = layouts.find((n) => n === value.size) ?? 4;
		const page = Number.isSafeInteger(value.page) ? value.page : 0;
		return { ids: [...ids], size, page: Math.max(0, Math.min(page, Math.ceil(ids.size / size) - 1)) };
	} catch {
		return { ids: [], size: 4, page: 0 };
	}
}

export function useFocus() {
	const server = useStore((s) => s.client?.target);
	const user = useCenter((s) => s.status?.user?.id);
	// The desktop sidecar picks a fresh port on launch.
	const key = `bambao.focus.${JSON.stringify([server?.label === "local" ? "local" : server?.httpBase, user ?? null])}`;
	const raw = useSyncExternalStore(listen, () => localStorage.getItem(key));
	return useMemo(() => {
		const state = parseFocus(raw);
		function update(edit: (current: Focus) => void) {
			const current = parseFocus(localStorage.getItem(key));
			edit(current);
			localStorage.setItem(key, JSON.stringify(current));
			window.dispatchEvent(new Event(change));
		}
		return { ...state, key, update, toggle(id: string) {
			update((current) => {
				if (current.ids.includes(id)) current.ids = current.ids.filter((x) => x !== id);
				else {
					current.page = Math.floor(current.ids.length / current.size);
					current.ids.push(id);
				}
			});
		} };
	}, [key, raw]);
}
