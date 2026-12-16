import clsx from "clsx";
import { SENSITIVE_CAPABILITIES, type PluginCapability, type PluginFinding, type PluginPermissions } from "@bambao/protocol";
import { AppWindow, CircleCheck, CircleX, Cpu, FileText, Globe, Puzzle, Slash, SquareTerminal, TextQuote, TriangleAlert, Webhook, Wrench } from "lucide-react";
import type { ReactNode } from "react";
import { useT } from "../../lib/i18n.ts";
import { PM } from "./messages.ts";

const CAP_ICON: Record<PluginCapability, typeof Wrench> = {
	tools: Wrench,
	commands: Slash,
	panels: AppWindow,
	context: TextQuote,
	hooks: Webhook,
	files: FileText,
	process: SquareTerminal,
	network: Globe,
	system: Cpu,
};

export const isSensitive = (c: PluginCapability) => SENSITIVE_CAPABILITIES.includes(c);

/** An emoji, or a small picture the author uploaded; a puzzle piece when there is none. */
export function PluginIcon({ icon, size = "md" }: { icon: string | null | undefined; size?: "md" | "lg" }) {
	const box = size === "lg" ? "size-14 rounded-2xl text-3xl" : "size-10 rounded-xl text-xl";
	return (
		<div className={clsx("grid shrink-0 place-items-center overflow-hidden bg-ink-850", box)} aria-hidden="true">
			{icon?.startsWith("data:image/") ? <img src={icon} alt="" className="size-full object-cover" /> : icon ? <span>{icon}</span> : <Puzzle className="size-1/2 text-ink-500" />}
		</div>
	);
}

/** The short tags on a card; the ones worth a second look are amber. */
export function CapabilityChips({ caps, hosts }: { caps: readonly PluginCapability[]; hosts?: readonly string[] }) {
	const t = useT(PM);
	return (
		<div className="flex flex-wrap gap-1">
			{caps.map((c) => (
				<span key={c} className={clsx("rounded-md px-1.5 py-px text-[11px] whitespace-nowrap", isSensitive(c) ? "bg-amber-500/10 text-amber-400" : "bg-ink-850 text-ink-400")}>
					{t(`chip_${c}`)}
				</span>
			))}
			{hosts?.map((h) => (
				<span key={h} className="rounded-md bg-amber-500/10 px-1.5 py-px font-mono text-[11px] whitespace-nowrap text-amber-400">
					{h === "*" ? t("hostsAny") : h}
				</span>
			))}
		</div>
	);
}

/** One line per capability, in plain words. `added` marks what a new version asks for on top of the old one. */
export function PermissionList({ permissions, tools, commands, added, extra }: { permissions: PluginPermissions; tools?: readonly string[]; commands?: readonly string[]; added?: PluginPermissions; extra?: ReactNode }) {
	const t = useT(PM);
	// A new address counts as new too: the network row is highlighted even when the plugin was already online.
	const isNew = (c: PluginCapability) => (added?.capabilities.includes(c) ?? false) || (c === "network" && (added?.hosts.length ?? 0) > 0);
	const hosts = permissions.hosts.includes("*") ? t("hostsAny") : permissions.hosts.length ? t("hostsList", { list: permissions.hosts.join(", ") }) : "";
	return (
		<ul className="divide-y overflow-hidden rounded-xl border hairline divide-[rgb(var(--hair)/0.08)]">
			{permissions.capabilities.map((c) => {
				const Icon = CAP_ICON[c];
				const detail = c === "tools" && tools?.length ? tools.join("  ") : c === "commands" && commands?.length ? commands.map((x) => `/${x}`).join("  ") : c === "network" ? hosts : "";
				return (
					<li key={c} className={clsx("flex items-start gap-2.5 px-3 py-2 text-sm", isNew(c) && "bg-amber-500/10")}>
						<Icon className={clsx("mt-0.5 size-4 shrink-0", isNew(c) || isSensitive(c) ? "text-amber-400" : "text-ink-500")} />
						<span className="min-w-0">
							{isNew(c) && <b className="text-amber-400">{t("addedTag")}</b>}
							{t(`cap_${c}`)}
							{detail && <span className="block font-mono text-xs break-words text-ink-500">{detail}</span>}
						</span>
					</li>
				);
			})}
			{!permissions.capabilities.includes("network") && (
				<li className="flex items-center gap-2.5 px-3 py-2 text-sm text-ink-500">
					<Globe className="size-4 shrink-0" /> {t("noNetwork")}
				</li>
			)}
			{extra}
		</ul>
	);
}

/** What the analysis flagged: red for what blocks a version, amber for what reviewers looked at. */
export function Findings({ findings, clean = true }: { findings: readonly PluginFinding[]; clean?: boolean }) {
	const t = useT(PM);
	if (!findings.length) {
		return clean ? (
			<p className="flex items-start gap-2 rounded-xl bg-ink-850 px-3 py-2 text-sm text-ink-300">
				<CircleCheck className="mt-0.5 size-4 shrink-0 text-moss-400" /> {t("analysisClean")}
			</p>
		) : null;
	}
	return (
		<ul className="space-y-1.5">
			{findings.map((f, i) => (
				<li key={i} className={clsx("flex items-start gap-2 rounded-xl px-3 py-2 text-sm", f.level === "block" ? "bg-rose-500/10 text-rose-400" : "bg-amber-500/10 text-amber-300")}>
					{f.level === "block" ? <CircleX className="mt-0.5 size-4 shrink-0" /> : <TriangleAlert className="mt-0.5 size-4 shrink-0" />}
					<span className="min-w-0 break-words">
						{t(`rule_${f.rule}`)}
						{f.detail && <> · <code className="font-mono text-xs">{f.detail}</code></>}
						{f.file && <> · <code className="font-mono text-xs">{f.file}{f.line ? `:${f.line}` : ""}</code></>}
					</span>
				</li>
			))}
		</ul>
	);
}
