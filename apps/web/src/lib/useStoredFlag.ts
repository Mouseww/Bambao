import { useCallback, useState } from "react";
import { parseFlag } from "./spaceAbove.ts";

function read(key: string, fallback: boolean): boolean {
	try {
		return parseFlag(localStorage.getItem(key), fallback);
	} catch {
		return fallback;
	}
}

/** A boolean UI preference remembered in localStorage under `key`. Storage failures only lose the memory, never the toggle. */
export function useStoredFlag(key: string, fallback: boolean): [boolean, () => void] {
	const [value, setValue] = useState<boolean>(() => read(key, fallback));
	const toggle = useCallback(() => {
		setValue((prev) => {
			const next = !prev;
			try {
				localStorage.setItem(key, next ? "1" : "0");
			} catch {
				// Private mode or quota: the choice just does not persist.
			}
			return next;
		});
	}, [key]);
	return [value, toggle];
}
