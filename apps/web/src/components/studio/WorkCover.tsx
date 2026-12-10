import clsx from "clsx";

/** The five book colours: deep teal, ochre, indigo, vermilion, tan. A work always gets the same one from its name. */
const COVERS = ["#2f5d62", "#8a6a2a", "#3e4f8a", "#9a3a30", "#6b5440"] as const;

export function coverColor(name: string): string {
	let h = 0;
	for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
	return COVERS[h % COVERS.length]!;
}

/** A little book: the work's title set vertically on a coloured cover with a spine and, on the large size, a red seal. */
export function WorkCover({ name, title, size = "sm", className }: { name: string; title: string; size?: "sm" | "lg"; className?: string }) {
	const chars = [...title];
	const shown = chars.slice(0, size === "lg" ? 8 : 4).join("");
	return (
		<span className={clsx("cover", size === "lg" ? "cover-lg" : "cover-sm", className)} style={{ background: coverColor(name) }} aria-hidden>
			{shown}
			<span className="cover-seal">{chars[0] ?? ""}</span>
		</span>
	);
}
