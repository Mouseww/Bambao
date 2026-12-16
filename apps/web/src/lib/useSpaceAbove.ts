import { useEffect, useState, type RefObject } from "react";
import { spaceAbove } from "./spaceAbove.ts";

function measure(el: HTMLElement): number {
	const bar = document.querySelector(".titlebar");
	const inset = bar ? bar.getBoundingClientRect().bottom : 0;
	return spaceAbove(el.getBoundingClientRect().top, inset);
}

/** Max height (px) for a popover opening upward from `anchor`; measured when it opens and on window resize. Undefined while closed. */
export function useSpaceAbove(open: boolean, anchor: RefObject<HTMLElement | null>): number | undefined {
	const [max, setMax] = useState<number | undefined>(undefined);
	useEffect(() => {
		if (!open) {
			setMax(undefined);
			return;
		}
		const update = (): void => {
			if (anchor.current) setMax(measure(anchor.current));
		};
		update();
		window.addEventListener("resize", update);
		return () => window.removeEventListener("resize", update);
	}, [open, anchor]);
	return max;
}
