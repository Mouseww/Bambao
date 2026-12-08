import { CircleCheck, Download, ExternalLink, LoaderCircle, RefreshCw, Search, Store } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SkillImportResult, SkillListing, SkillMarketPage } from "@bambao/protocol";
import { defineMessages, useT } from "../lib/i18n.ts";
import { pluginCall, toast } from "../lib/store.ts";
import { Badge, Button, Empty, Input, Select } from "./ui.tsx";

const M = defineMessages({
	zh: {
		title: "技能市场",
		subtitle: "来自 GitHub 仓库的技能。安装即把技能文件夹下载到 Bambao 技能库",
		search: "搜索技能…",
		refresh: "刷新",
		install: "安装",
		installing: "安装中…",
		installed: "已安装",
		reinstall: "重新安装",
		trust: "技能可能让模型执行脚本。只安装可信来源的技能，安装前可先点开链接查看内容。",
		empty: "没有找到匹配的技能",
		loading: "加载中…",
		unavailable: "无法读取来源 {source}：{message}",
		done: "已安装技能 {name}",
		skipped: "未安装 {name}：{reason}",
		source: "来源",
		close: "返回",
		allSources: "全部来源",
		loadingSources: "正在加载来源 {done}/{total}…",
		count: "共 {n} 个技能",
		sourcesHint: "可在 config.json 的 pluginSettings.skills.sources 中添加 owner/repo 或 owner/repo@分支",
	},
	en: {
		title: "Skill market",
		subtitle: "Skills from GitHub repositories. Installing downloads the skill folder into the Bambao skill library",
		search: "Search skills…",
		refresh: "Refresh",
		install: "Install",
		installing: "Installing…",
		installed: "Installed",
		reinstall: "Reinstall",
		trust: "Skills can tell the model to run scripts. Only install from sources you trust, and open the link to review a skill first.",
		empty: "No matching skills",
		loading: "Loading…",
		unavailable: "Could not read source {source}: {message}",
		done: "Installed skill {name}",
		skipped: "Not installed {name}: {reason}",
		source: "Source",
		close: "Back",
		allSources: "All sources",
		loadingSources: "Loading sources {done}/{total}…",
		count: "{n} skills",
		sourcesHint: "Add owner/repo or owner/repo@branch under pluginSettings.skills.sources in config.json",
	},
});

const keyOf = (l: SkillListing) => `${l.source}:${l.path}`;

export function SkillMarket({ onClose, onInstalled }: { onClose: () => void; onInstalled: (names: string[]) => Promise<void> }) {
	const t = useT(M);
	const [bySource, setBySource] = useState<Record<string, SkillListing[]>>({});
	const [sources, setSources] = useState<string[]>([]);
	const [done, setDone] = useState(0);
	const [loading, setLoading] = useState(true);
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	// Only the newest load may write, so a refresh cannot be overwritten by a slower earlier one.
	const latest = useRef(0);

	const load = async (refresh = false) => {
		const id = ++latest.current;
		setLoading(true);
		setDone(0);
		const ids = await pluginCall<string[]>("skills", "marketSources");
		if (id !== latest.current) return;
		if (!ids) {
			setLoading(false);
			return;
		}
		setSources(ids);
		if (refresh) setBySource({});
		await Promise.all(
			ids.map(async (source) => {
				const res = await pluginCall<SkillMarketPage>("skills", "marketList", { source, refresh });
				if (id !== latest.current) return;
				setDone((n) => n + 1);
				if (!res) return;
				setBySource((prev) => ({ ...prev, [source]: res.items }));
				for (const e of res.errors) toast(t("unavailable", { source: e.source, message: e.message }), "error");
			}),
		);
		if (id === latest.current) setLoading(false);
	};
	useEffect(() => {
		void load();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	const shown = useMemo(() => {
		const q = query.trim().toLowerCase();
		const items = sources.flatMap((src) => bySource[src] ?? []).filter((i) => !filter || i.source === filter);
		return q ? items.filter((i) => `${i.name} ${i.description}`.toLowerCase().includes(q)) : items;
	}, [bySource, sources, query, filter]);

	const install = async (item: SkillListing) => {
		setBusy(keyOf(item));
		const res = await pluginCall<SkillImportResult>("skills", "marketInstall", { source: item.source, path: item.path, overwrite: item.installed === true });
		setBusy(null);
		if (!res) return;
		for (const s of res.skipped) toast(t("skipped", { name: s.name, reason: s.reason }), "error");
		if (res.installed.length) {
			toast(t("done", { name: res.installed.join(", ") }));
			await onInstalled(res.installed);
			const names = new Set(res.installed);
			setBySource((prev) => Object.fromEntries(Object.entries(prev).map(([k, v]) => [k, v.map((i) => (names.has(i.name) ? { ...i, installed: true } : i))])));
		}
	};

	return (
		<div className="mx-auto max-w-3xl animate-rise space-y-4 p-4 @3xl:p-8">
			<div className="flex items-center gap-2">
				<Store className="size-5 text-ink-300" />
				<h2 className="font-display text-lg font-semibold">{t("title")}</h2>
				<div className="flex-1" />
				<Button variant="outline" disabled={loading} onClick={() => void load(true)}>
					<RefreshCw className={loading ? "size-4 animate-spin" : "size-4"} /> {t("refresh")}
				</Button>
				<Button variant="ghost" onClick={onClose}>
					{t("close")}
				</Button>
			</div>
			<p className="text-sm text-ink-400">{t("subtitle")}</p>
			<div className="flex gap-2">
				<div className="relative min-w-0 flex-1">
					<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-500" />
					<Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("search")} className="pl-9!" />
				</div>
				<Select value={filter} onChange={(e) => setFilter(e.target.value)} className="w-48! shrink-0" aria-label={t("source")}>
					<option value="">{t("allSources")}</option>
					{sources.map((src) => (
						<option key={src} value={src}>
							{src}
						</option>
					))}
				</Select>
			</div>
			<p className="text-xs text-ink-500">{loading ? t("loadingSources", { done, total: sources.length }) : t("count", { n: shown.length })}</p>
			<p className="rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2 text-xs text-amber-200">{t("trust")}</p>

			{loading && shown.length === 0 ? (
				<p className="flex items-center gap-2 py-6 text-sm text-ink-500">
					<LoaderCircle className="size-4 animate-spin" /> {t("loading")}
				</p>
			) : shown.length === 0 ? (
				<Empty icon={<Store className="size-5" />} title={t("empty")}>
					{t("sourcesHint")}
				</Empty>
			) : (
				<ul className="space-y-2">
					{shown.map((item) => (
						<li key={keyOf(item)} className="rounded-xl border hairline bg-ink-900/60 p-3">
							<div className="flex items-start gap-3">
								<div className="min-w-0 flex-1">
									<div className="flex flex-wrap items-center gap-2">
										<span className="font-mono text-sm text-ink-100">{item.name}</span>
										{item.installed && (
											<Badge tone="sky">
												<CircleCheck className="mr-1 inline size-3" />
												{t("installed")}
											</Badge>
										)}
										<span className="truncate text-xs text-ink-500" title={item.source}>
											{item.source}
										</span>
										<a href={item.url} target="_blank" rel="noreferrer" className="text-ink-500 hover:text-ink-100" aria-label={item.url} title={item.url}>
											<ExternalLink className="size-3.5" />
										</a>
									</div>
									<p className="mt-1 line-clamp-3 text-sm text-ink-300">{item.description}</p>
								</div>
								<Button variant={item.installed ? "outline" : "primary"} disabled={busy !== null} onClick={() => void install(item)}>
									{busy === keyOf(item) ? <LoaderCircle className="size-4 animate-spin" /> : <Download className="size-4" />}{" "}
									{busy === keyOf(item) ? t("installing") : item.installed ? t("reinstall") : t("install")}
								</Button>
							</div>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
