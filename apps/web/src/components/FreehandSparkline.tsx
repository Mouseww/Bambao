import type { FreehandPoint } from "@bambao/protocol";
import { type SparkBox, sparkline } from "../lib/freehand.ts";

/** Drawn at the popover's inner width; the SVG scales with it, keeping its proportions so the dots stay round. */
const BOX: SparkBox = { width: 292, height: 72, top: 6, bottom: 4, side: 4 };
const LABEL_GAP = 11;

export interface FreehandSparklineProps {
	series: readonly FreehandPoint[];
	/** Text under each tidied point ("整理"). */
	tidiedLabel: string;
}

/** Context size per model call (mockup C): shaded line, green dots where the model tidied, a dot on the latest call. */
export function FreehandSparkline({ series, tidiedLabel }: FreehandSparklineProps) {
	const spark = sparkline(series, BOX);
	const last = spark.points[spark.points.length - 1];
	if (!last) return null;
	return (
		<svg viewBox={`0 0 ${BOX.width} ${BOX.height}`} className="block h-auto w-full" aria-hidden="true">
			<path d={spark.area} fill="var(--color-ink-800)" />
			<line x1={0} x2={BOX.width} y1={spark.baseline} y2={spark.baseline} stroke="var(--color-ink-700)" strokeWidth="1" />
			<path d={spark.line} fill="none" stroke="var(--color-ink-400)" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
			{spark.points
				.filter((p) => p.tidied)
				.map((p) => (
					<g key={p.turn}>
						<circle cx={p.x} cy={p.y} r="2.75" fill="var(--color-moss-400)" />
						<text x={p.x} y={Math.min(p.y + LABEL_GAP, BOX.height - 1)} textAnchor="middle" fontSize="8.5" fill="var(--color-ink-500)">
							{tidiedLabel}
						</text>
					</g>
				))}
			<circle cx={last.x} cy={last.y} r="2.75" fill="var(--color-ink-200)" />
		</svg>
	);
}
