// Settings › Appearance › Sidebar: where each entry of the left sidebar shows (main list, under "More", hidden) and in
// what order. Kept on this device only (prefs); the sidebar itself reads the same prefs.
import clsx from "clsx";
import { GripVertical } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { PanelInfo } from "@bambao/protocol";
import { defineMessages, useT } from "../lib/i18n.ts";
import { type NavPlace, setPrefs, usePrefs } from "../lib/prefs.ts";
import { call, pluginActive, useStore } from "../lib/store.ts";
import { Section } from "./SettingsView.tsx";

const M = defineMessages({
	zh: {
		title: "侧边栏",
		hint: "拖动左侧手柄调整顺序；右侧设置入口是直接显示、放进「更多」还是隐藏。只影响这台设备。",
		fixed: "固定显示",
		startChat: "新对话",
		search: "搜索",
		focus: "关注面板",
		groups: "群组",
		studio: "创作",
		knowledge: "知识库",
		memory: "记忆",
		connectors: "连接器",
		automations: "自动化",
		flows: "流程编排",
		git: "Git",
		main: "显示",
		more: "更多",
		hidden: "隐藏",
		note: "隐藏的入口仍可从搜索打开。",
		reset: "恢复默认",
		drag: "拖动调整顺序",
	},
	en: {
		title: "Sidebar",
		hint: "Drag the handle to reorder; choose whether each entry shows directly, goes under More, or is hidden. Only affects this device.",
		fixed: "Always shown",
		startChat: "New chat",
		search: "Search",
		focus: "Focus panel",
		groups: "Groups",
		studio: "Studio",
		knowledge: "Knowledge",
		memory: "Memory",
		connectors: "Connectors",
		automations: "Automations",
		flows: "Flows",
		git: "Git",
		main: "Show",
		more: "More",
		hidden: "Hide",
		note: "Hidden entries can still be opened from search.",
		reset: "Restore defaults",
		drag: "Drag to reorder",
	},
});

interface CatalogEntry {
	key: string;
	label: string;
	home: NavPlace;
}

const PLACES: NavPlace[] = ["main", "more", "hidden"];

export function SidebarSettings() {
	const t = useT(M);
	const plugins = useStore((s) => s.plugins);
	const conn = useStore((s) => s.conn);
	const place = usePrefs((p) => p.sidebarNav);
	const order = usePrefs((p) => p.sidebarOrder);
	const [panels, setPanels] = useState<PanelInfo[]>([]);
	const [dragKey, setDragKey] = useState<string | null>(null);
	const [overKey, setOverKey] = useState<string | null>(null);

	useEffect(() => {
		if (conn !== "open") return;
		void call((c) => c.rpc("plugin.list", {})).then((list) => list && setPanels(list.flatMap((p) => (p.status === "loaded" ? p.panels : []))));
	}, [conn, plugins]);

	// The same entries, in the same default order, as the sidebar builds them.
	const catalog = useMemo<CatalogEntry[]>(
		() => [
			{ key: "focus", label: t("focus"), home: "main" as const },
			...(pluginActive(plugins, "groups") ? [{ key: "groups", label: t("groups"), home: "main" as const }] : []),
			...(pluginActive(plugins, "studio") ? [{ key: "studio", label: t("studio"), home: "main" as const }] : []),
			{ key: "knowledge", label: t("knowledge"), home: "main" as const },
			{ key: "memory", label: t("memory"), home: "more" as const },
			{ key: "connectors", label: t("connectors"), home: "more" as const },
			...(pluginActive(plugins, "automations") ? [{ key: "automations", label: t("automations"), home: "more" as const }] : []),
			...(pluginActive(plugins, "flows") ? [{ key: "flows", label: t("flows"), home: "more" as const }] : []),
			...(pluginActive(plugins, "git") ? [{ key: "git", label: t("git"), home: "more" as const }] : []),
			...panels.map((p) => ({ key: `${p.plugin}:${p.id}`, label: p.title, home: "more" as const })),
		],
		[plugins, panels, t],
	);
	const rank = (key: string) => order.indexOf(key) + 1 || order.length + 1;
	const rows = useMemo(() => [...catalog].sort((a, b) => rank(a.key) - rank(b.key)), [catalog, order]);

	const move = (from: string, to: string) => {
		if (from === to) return;
		const keys = rows.map((r) => r.key);
		keys.splice(keys.indexOf(from), 1);
		keys.splice(keys.indexOf(to), 0, from);
		setPrefs({ sidebarOrder: keys });
	};
	const customised = order.length > 0 || Object.keys(place).length > 0;

	return (
		<Section title={t("title")}>
			<p className="px-4 py-3.5 text-xs text-ink-500">{t("hint")}</p>
			{[t("startChat"), t("search")].map((label) => (
				<div key={label} className="flex items-center gap-3 px-4 py-3">
					<span className="w-4 max-md:hidden" />
					<span className="flex-1 text-sm text-ink-100">{label}</span>
					<span className="text-xs text-ink-500">{t("fixed")}</span>
				</div>
			))}
			{rows.map((r) => {
				const current = place[r.key] ?? r.home;
				return (
					<div
						key={r.key}
						onDragOver={(e) => {
							if (!dragKey) return;
							e.preventDefault();
							setOverKey(r.key);
						}}
						onDrop={(e) => {
							e.preventDefault();
							if (dragKey) move(dragKey, r.key);
							setDragKey(null);
							setOverKey(null);
						}}
						className={clsx("flex items-center gap-3 px-4 py-3 transition-colors", dragKey === r.key && "bg-ember-500/10 opacity-70", overKey === r.key && dragKey !== r.key && "shadow-[inset_0_2px_0_var(--color-ember-500)]")}
					>
						<span
							draggable
							title={t("drag")}
							aria-label={t("drag")}
							onDragStart={(e) => {
								setDragKey(r.key);
								e.dataTransfer.effectAllowed = "move";
								e.dataTransfer.setData("text/plain", r.key);
								const row = (e.currentTarget as HTMLElement).parentElement;
								if (row) e.dataTransfer.setDragImage(row, 16, 16);
							}}
							onDragEnd={() => {
								setDragKey(null);
								setOverKey(null);
							}}
							className="cursor-grab text-ink-500 hover:text-ink-200 active:cursor-grabbing max-md:hidden"
						>
							<GripVertical className="size-4" />
						</span>
						<span className="min-w-0 flex-1 truncate text-sm text-ink-100">{r.label}</span>
						<div className="flex rounded-lg border border-ink-700 bg-ink-950/60 p-0.5">
							{PLACES.map((p) => (
								<button
									key={p}
									type="button"
									onClick={() => setPrefs({ sidebarNav: { ...place, [r.key]: p } })}
									aria-pressed={current === p}
									className={clsx("rounded-md px-3 py-1.5 text-xs transition-colors", current === p ? "bg-ink-800 text-ink-100 shadow-sm" : "text-ink-400 hover:text-ink-200")}
								>
									{t(p)}
								</button>
							))}
						</div>
					</div>
				);
			})}
			<div className="flex items-center justify-between px-4 py-3 text-xs text-ink-500">
				<span>{t("note")}</span>
				<button type="button" disabled={!customised} onClick={() => setPrefs({ sidebarNav: {}, sidebarOrder: [] })} className="text-ember-300 hover:underline disabled:opacity-40">
					{t("reset")}
				</button>
			</div>
		</Section>
	);
}
