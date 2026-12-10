import clsx from "clsx";

/** Avatar colours of the studio: teal, vermilion, tan, indigo, ochre. A name always maps to the same one, so a character looks the same in the novel, comic and video. */
const FACES = ["#2f5d62", "#b8352a", "#8a6a4a", "#3e4f8a", "#a8730a"] as const;

export function faceColor(name: string): string {
	let h = 0;
	for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
	return FACES[h % FACES.length]!;
}

/** The round avatar: the first character of the name, in the serif face, on the character's colour. */
export function Face({ name, size = "sm", className }: { name: string; size?: "sm" | "lg"; className?: string }) {
	return (
		<span className={clsx("face", size === "lg" && "face-lg", className)} style={{ background: faceColor(name) }} aria-hidden>
			{[...name][0] ?? "?"}
		</span>
	);
}

/** A small pill with the avatar and the name; `on` shows it as picked. */
export function PersonChip({ name, on, onClick, title }: { name: string; on?: boolean; onClick?: () => void; title?: string }) {
	const cls = clsx("inline-flex h-[26px] items-center gap-1.5 rounded-full border py-0 pr-2.5 pl-[3px] text-xs transition-colors", on ? "border-transparent bg-[color-mix(in_srgb,var(--daiqing)_12%,transparent)] font-medium text-[var(--daiqing)]" : "border-ink-700 text-ink-300 hover:bg-[rgb(var(--hair)/0.05)]");
	const body = (
		<>
			<Face name={name} />
			{name}
		</>
	);
	return onClick ? (
		<button type="button" onClick={onClick} title={title} className={cls}>
			{body}
		</button>
	) : (
		<span title={title} className={cls}>
			{body}
		</span>
	);
}
