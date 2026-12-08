// Remembered choices of the desktop pet: its size and where its window was left.
export const PET_CELL_W = 192;
export const PET_CELL_H = 208;
/** small, medium, large: drawing scale relative to one sheet cell. */
export const PET_SIZES = [0.45, 0.6, 0.85] as const;
const SIZE_KEY = "bambao.pet.size";
const WIN_KEY = "bambao.pet.win";

export function loadSizeIndex(): number {
	const raw = localStorage.getItem(SIZE_KEY);
	const v = raw === null ? Number.NaN : Number(raw);
	return Number.isInteger(v) && v >= 0 && v < PET_SIZES.length ? v : 1;
}

export function saveSizeIndex(i: number): void {
	localStorage.setItem(SIZE_KEY, String(i));
}

export function petDims(scale: number): { w: number; h: number } {
	return { w: Math.round(PET_CELL_W * scale), h: Math.round(PET_CELL_H * scale) };
}

/** Where the window was left, in physical screen pixels. */
export interface WinPos {
	x: number;
	y: number;
}

export function loadWinPos(): WinPos | null {
	try {
		const v = JSON.parse(localStorage.getItem(WIN_KEY) ?? "null") as WinPos | null;
		return v && Number.isFinite(v.x) && Number.isFinite(v.y) ? v : null;
	} catch {
		return null;
	}
}

export function saveWinPos(p: WinPos): void {
	localStorage.setItem(WIN_KEY, JSON.stringify(p));
}
