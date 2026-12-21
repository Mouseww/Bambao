import { useState } from "react";
import type { AutomationSchedule } from "@bambao/protocol";
import { defineMessages, useT } from "../lib/i18n.ts";
import { Input, Select } from "./ui.tsx";

const M = defineMessages({
	zh: { every: "每隔", minute: "分钟", hour: "小时", day: "天", month: "个月", year: "年" },
	en: { every: "Every", minute: "minutes", hour: "hours", day: "days", month: "months", year: "years" },
});

type Unit = "minute" | "hour" | "day" | "month" | "year";
type Stepped = Extract<AutomationSchedule, { type: "interval" | "calendar" }>;

const MINUTES: Record<"minute" | "hour" | "day", number> = { minute: 1, hour: 60, day: 1440 };
/** Same bounds as the schedulers: minutes cap at a week, months at 120, years at 10. */
const MAX: Record<Unit, number> = { minute: 10080, hour: 168, day: 7, month: 120, year: 10 };
const MIN: Record<Unit, number> = { minute: 5, hour: 1, day: 1, month: 1, year: 1 };

const unitOf = (s: Stepped): Unit => (s.type === "calendar" ? s.unit : s.minutes % 1440 === 0 ? "day" : s.minutes % 60 === 0 ? "hour" : "minute");
const countOf = (s: Stepped): number => (s.type === "calendar" ? s.every : s.minutes / MINUTES[unitOf(s) as "minute" | "hour" | "day"]);
const build = (n: number, unit: Unit): Stepped => (unit === "month" || unit === "year" ? { type: "calendar", every: n, unit } : { type: "interval", minutes: n * MINUTES[unit] });

/** True when the schedule's step is outside what the schedulers accept (shown by the caller). */
export function intervalInvalid(s: Stepped): boolean {
	const n = countOf(s);
	const unit = unitOf(s);
	return !Number.isInteger(n) || n < MIN[unit] || n > MAX[unit];
}

/** "Every [N] [unit]" for the fixed-interval and calendar-step schedules. The unit is kept in local state so typing "60" minutes does not flip to "1 hour" mid-edit. */
export function IntervalField({ value, onChange, inputClass = "w-24" }: { value: Stepped; onChange: (s: Stepped) => void; inputClass?: string }) {
	const t = useT(M);
	const [unit, setUnit] = useState<Unit>(() => unitOf(value));
	const count = value.type === "calendar" ? value.every : value.minutes / MINUTES[unit as "minute" | "hour" | "day"];
	return (
		<div className="flex min-w-0 flex-1 items-center gap-2 text-sm text-ink-400">
			{t("every")}
			<Input type="number" min={MIN[unit]} max={MAX[unit]} value={Number.isFinite(count) ? count : ""} onChange={(e) => onChange(build(Number(e.target.value), unit))} className={inputClass} />
			<Select
				value={unit}
				onChange={(e) => {
					const next = e.target.value as Unit;
					setUnit(next);
					onChange(build(Math.min(Math.max(Number.isFinite(count) && count >= 1 ? Math.round(count) : 1, MIN[next]), MAX[next]), next));
				}}
				className="w-24"
			>
				{(["minute", "hour", "day", "month", "year"] as const).map((u) => (
					<option key={u} value={u}>
						{t(u)}
					</option>
				))}
			</Select>
		</div>
	);
}
