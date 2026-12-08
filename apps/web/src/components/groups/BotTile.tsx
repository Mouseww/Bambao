import clsx from "clsx";
import { Asterisk, Flame, Hexagon } from "lucide-react";
import type { CSSProperties } from "react";
import type { Bot, BotRuntime } from "./api.ts";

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

export const RUNTIME_LABEL: Record<BotRuntime, string> = { pi: "PI", "claude-code": "Claude Code", codex: "Codex" };

const RuntimeIcon = ({ runtime }: { runtime: BotRuntime }) => (runtime === "claude-code" ? <Asterisk /> : runtime === "codex" ? <Hexagon /> : <Flame />);

export type TileSize = "xs" | "sm" | "md" | "lg" | "xl";
const PX: Record<TileSize, number> = { xs: 18, sm: 22, md: 28, lg: 32, xl: 44 };

interface BotTileProps {
	/** Undefined: a member that has been removed. */
	bot: Pick<Bot, "name" | "hue" | "image" | "runtime"> | undefined;
	size?: TileSize;
	/** The member is talking right now. */
	live?: boolean;
	/** Show the runtime badge (never at the two smallest sizes). */
	badge?: boolean;
	className?: string;
}

/** A member's face: its picture, or the first letter of its name on a tinted tile. */
export function BotTile({ bot, size = "lg", live, badge = true, className }: BotTileProps) {
	const style = { "--s": `${PX[size]}px`, "--h": hueOf(bot), ...(bot?.image ? { backgroundImage: `url(${bot.image})` } : {}) } as CSSProperties;
	return (
		<span className={clsx("bot-tile", bot?.image && "has-image", live && "live", !bot && "opacity-50", className)} style={style} aria-hidden>
			{bot ? (bot.image ? null : [...bot.name][0]) : "?"}
			{badge && bot && size !== "xs" && size !== "sm" && (
				<span className="rt">
					<RuntimeIcon runtime={bot.runtime ?? "pi"} />
				</span>
			)}
		</span>
	);
}

/** Faces of several members, side by side. */
export function BotFaces({ bots, max = 5, size = "md" }: { bots: readonly Pick<Bot, "name" | "hue" | "image" | "runtime">[]; max?: number; size?: TileSize }) {
	return (
		<span className="bot-faces flex">
			{bots.slice(0, max).map((b, i) => (
				<BotTile key={i} bot={b} size={size} badge={false} />
			))}
		</span>
	);
}
