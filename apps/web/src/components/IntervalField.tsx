import { useState } from "react";
import type { AutomationSchedule } from "@bambao/protocol";
import { defineMessages, useT } from "../lib/i18n.ts";
import { Input, Select } from "./ui.tsx";

const M = defineMessages({
	zh: { every: "每隔", minute: "分钟", hour: "小时", day: "天", month: "个月", year: "年", start: "首次运行", startHint: "留空则从现在起一个周期后" },
	en: { every: "Every", minute: "minutes", hour: "hours", day: "days", month: "months", year: "years", start: "First run", startHint: "Empty: one period from now" },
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

/** `<input type="datetime-local">` speaks local time without a zone. */
export const toLocalInput = (iso: string) => {
	const d = new Date(iso);
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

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
	// Changing the step must not drop the chosen start.
	const step = (n: number, u: Unit) => onChange({ ...build(n, u), ...(value.startAt ? { startAt: value.startAt } : {}) });
	return (
		<div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-sm text-ink-400">
			{t("every")}
			<Input type="number" min={MIN[unit]} max={MAX[unit]} value={Number.isFinite(count) ? count : ""} onChange={(e) => step(Number(e.target.value), unit)} className={inputClass} />
			<Select
				value={unit}
				onChange={(e) => {
					const next = e.target.value as Unit;
					setUnit(next);
					step(Math.min(Math.max(Number.isFinite(count) && count >= 1 ? Math.round(count) : 1, MIN[next]), MAX[next]), next);
				}}
				className="w-24"
			>
				{(["minute", "hour", "day", "month", "year"] as const).map((u) => (
					<option key={u} value={u}>
						{t(u)}
					</option>
				))}
			</Select>
			<label className="flex basis-full flex-wrap items-center gap-2">
				{t("start")}
				<Input
					type="datetime-local"
					value={value.startAt ? toLocalInput(value.startAt) : ""}
					onChange={(e) => {
						const { startAt: _drop, ...rest } = value;
						onChange(e.target.value ? { ...rest, startAt: new Date(e.target.value).toISOString() } : rest);
					}}
					className="w-52"
				/>
				<span className="text-xs text-ink-500">{t("startHint")}</span>
			</label>
		</div>
	);
}
