import clsx from "clsx";
import { Asterisk, Flame, Hexagon } from "lucide-react";
import type { CSSProperties } from "react";
import type { Bot, BotRuntime } from "./api.ts";
import { BOT_SHAPES, type BotShape } from "./shapes.ts";

/** Eight hues, far apart and away from the brand orange, so neighbours in a list are easy to tell. */
export const HUES = [38, 96, 168, 196, 222, 268, 300, 342] as const;

/** The member's own hue, or one picked from its name so it stays the same everywhere. */
export function hueOf(bot: Pick<Bot, "name" | "hue"> | undefined): number {
	if (!bot) return 0;
	if (bot.hue !== undefined) return bot.hue;
	let h = 0;
	for (const ch of bot.name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
	return HUES[h % HUES.length] as number;
}

/** The member's own outline, or one picked from its name so it stays the same everywhere. */
export function shapeOf(bot: Pick<Bot, "name" | "shape"> | undefined): BotShape {
	if (bot?.shape) return bot.shape;
	let h = 7;
	for (const ch of bot?.name ?? "") h = (h * 17 + ch.codePointAt(0)!) >>> 0;
	return BOT_SHAPES[h % BOT_SHAPES.length] as BotShape;
}

const EYES = <path d="M15 20l-.4 3M25 20l-.4 3" stroke="#fff" strokeWidth="3" strokeLinecap="round" fill="none" />;
/** Six flat outlines with two small eyes; the colour comes from the tile (currentColor). */
const SHAPE_ART: Record<BotShape, React.ReactNode> = {
	drop: <path d="M20 4C24 11 33 16 33 25a13 13 0 0 1-26 0C7 16 16 11 20 4Z" fill="currentColor" />,
	squircle: <rect x="6" y="6" width="28" height="28" rx="10" transform="rotate(12 20 20)" fill="currentColor" />,
	flower: (
		<g fill="currentColor">
			<circle cx="14" cy="14" r="9" />
			<circle cx="26" cy="14" r="9" />
			<circle cx="14" cy="26" r="9" />
			<circle cx="26" cy="26" r="9" />
			<rect x="12" y="12" width="16" height="16" />
		</g>
	),
	star: <path d="M20 5Q23 17 35 20Q23 23 20 35Q17 23 5 20Q17 17 20 5Z" fill="currentColor" stroke="currentColor" strokeWidth="5" strokeLinejoin="round" />,
	loaf: <rect x="3" y="11" width="34" height="19" rx="9.5" transform="rotate(-10 20 20)" fill="currentColor" />,
	blob: <path d="M10 12C14 5 28 4 33 12C38 20 33 33 22 35C11 37 3 27 5 20C6 16 8 14 10 12Z" fill="currentColor" />,
};

/** Drawn face for one shape, sized by its parent. */
export function ShapeFace({ shape }: { shape: BotShape }) {
	return (
		<svg viewBox="0 0 40 40" aria-hidden>
			{SHAPE_ART[shape]}
			{EYES}
		</svg>
	);
}

export const RUNTIME_LABEL: Record<BotRuntime, string> = { pi: "PI", "claude-code": "Claude Code", codex: "Codex" };

const RuntimeIcon = ({ runtime }: { runtime: BotRuntime }) => (runtime === "claude-code" ? <Asterisk /> : runtime === "codex" ? <Hexagon /> : <Flame />);

export type TileSize = "xs" | "sm" | "md" | "lg" | "xl";
const PX: Record<TileSize, number> = { xs: 18, sm: 22, md: 28, lg: 32, xl: 44 };

interface BotTileProps {
	/** Undefined: a member that has been removed. */
	bot: Pick<Bot, "name" | "hue" | "image" | "runtime" | "shape"> | undefined;
	size?: TileSize;
	/** The member is talking right now. */
	live?: boolean;
	/** Show the runtime badge (never at the two smallest sizes). */
	badge?: boolean;
	className?: string;
}

/** A member's face: its picture, or its drawn shape in its colour (a removed member keeps a plain "?" tile). */
export function BotTile({ bot, size = "lg", live, badge = true, className }: BotTileProps) {
	const style = { "--s": `${PX[size]}px`, "--h": hueOf(bot), ...(bot?.image ? { backgroundImage: `url(${bot.image})` } : {}) } as CSSProperties;
	const drawn = Boolean(bot && !bot.image);
	return (
		<span className={clsx("bot-tile", bot?.image && "has-image", drawn && "shape", live && "live", !bot && "opacity-50", className)} style={style} aria-hidden>
			{bot ? (bot.image ? null : <ShapeFace shape={shapeOf(bot)} />) : "?"}
			{badge && bot && size !== "xs" && size !== "sm" && (
				<span className="rt">
					<RuntimeIcon runtime={bot.runtime ?? "pi"} />
				</span>
			)}
		</span>
	);
}

/** Faces of several members, side by side. */
export function BotFaces({ bots, max = 5, size = "md" }: { bots: readonly Pick<Bot, "name" | "hue" | "image" | "runtime" | "shape">[]; max?: number; size?: TileSize }) {
	return (
		<span className="bot-faces flex">
			{bots.slice(0, max).map((b, i) => (
				<BotTile key={i} bot={b} size={size} badge={false} />
			))}
		</span>
	);
}

/** A group's face: its members' faces in one tile (one member: that face; two to four: side by side or in a square). */
export function GroupFace({ bots, size = 36 }: { bots: readonly Pick<Bot, "name" | "hue" | "image" | "runtime" | "shape">[]; size?: number }) {
	const shown = bots.slice(0, 4);
	const inner = shown.length <= 1 ? size - 8 : Math.floor((size - 6) / 2);
	return (
		<span className="group-face" style={{ width: size, height: size, ["--n" as string]: shown.length > 1 ? 2 : 1 } as CSSProperties} aria-hidden>
			{shown.map((b, i) => (
				<span key={i} className="group-face-cell" style={{ width: inner, height: inner, ["--s" as string]: `${inner}px`, ["--h" as string]: hueOf(b) } as CSSProperties}>
					{b.image ? <span className="group-face-img" style={{ backgroundImage: `url(${b.image})` }} /> : <ShapeFace shape={shapeOf(b)} />}
				</span>
			))}
			{bots.length > 4 && <span className="group-face-more">+{bots.length - 4}</span>}
		</span>
	);
}
