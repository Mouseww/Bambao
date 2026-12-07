/** The plugin refuses pictures bigger than this many characters of data URL. */
export const MAX_AVATAR_CHARS = 200_000;
const SIZES = [256, 192, 128];
const QUALITIES = [0.9, 0.75, 0.6, 0.45];

/** Crop a picked file to a centred square and shrink it until it fits the plugin's limit; returns a data URL. */
export async function fileToAvatar(file: File): Promise<string> {
	const bitmap = await createImageBitmap(file);
	try {
		const side = Math.min(bitmap.width, bitmap.height);
		const sx = (bitmap.width - side) / 2;
		const sy = (bitmap.height - side) / 2;
		for (const size of SIZES) {
			const canvas = document.createElement("canvas");
			canvas.width = size;
			canvas.height = size;
			const ctx = canvas.getContext("2d");
			if (!ctx) throw new Error("no canvas");
			ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, size, size);
			for (const q of QUALITIES) {
				const url = canvas.toDataURL("image/webp", q);
				// Browsers without webp encoding quietly return png; both are accepted.
				if (url.length <= MAX_AVATAR_CHARS) return url;
			}
		}
		throw new Error("too large");
	} finally {
		bitmap.close();
	}
}
