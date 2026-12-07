import { CircleCheck, Download, ExternalLink, KeyRound, LoaderCircle, Search, Store } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { McpMarketListing, McpMarketOption, McpMarketPage } from "@bambao/protocol";
import { defineMessages, useT } from "../lib/i18n.ts";
import { pluginCall } from "../lib/store.ts";
import { Badge, Button, Empty, Input } from "./ui.tsx";

const M = defineMessages({
	zh: {
		title: "MCP 市场",
		subtitle: "来自官方 MCP Registry。选择运行方式后会打开编辑页，填好密钥并测试连接，再保存",
		search: "搜索 MCP 服务器…",
		close: "返回",
		installed: "已添加",
		install: "安装",
		needs: "需填写：{keys}",
		trust: "MCP 服务器会以本机权限运行（stdio）或接收模型发送的数据（远程）。只安装可信来源的服务器。",
		empty: "没有找到匹配的服务器",
		loading: "加载中…",
		loadMore: "加载更多",
		failed: "无法加载 MCP 市场：{message}",
		retry: "重试",
	},
	en: {
		title: "MCP market",
		subtitle: "From the official MCP Registry. Pick how to run it, then the editor opens so you can fill in keys, test the connection and save",
		search: "Search MCP servers…",
		close: "Back",
		installed: "Added",
		install: "Install",
		needs: "Needs: {keys}",
		trust: "MCP servers run with your local permissions (stdio) or receive data the model sends (remote). Only install servers you trust.",
		empty: "No matching servers",
		loading: "Loading…",
		loadMore: "Load more",
		failed: "Could not load the MCP market: {message}",
		retry: "Retry",
	},
});

interface Props {
	onClose: () => void;
	onPick: (listing: McpMarketListing, option: McpMarketOption) => void;
}

export function McpMarket({ onClose, onPick }: Props) {
	const t = useT(M);
	const [query, setQuery] = useState("");
	const [items, setItems] = useState<McpMarketListing[]>([]);
	const [cursor, setCursor] = useState<string | undefined>();
	const [loading, setLoading] = useState(true);
	const [failed, setFailed] = useState<string | null>(null);
	// Only the newest request may write results, so a slow earlier search cannot overwrite a later one.
	const latest = useRef(0);

	const run = async (q: string, next?: string) => {
		const id = ++latest.current;
		setLoading(true);
		setFailed(null);
		let page: McpMarketPage | undefined;
		let error: string | null = null;
		try {
			page = await pluginCall<McpMarketPage>("mcp", "marketSearch", { query: q, cursor: next });
		} catch (err) {
			error = err instanceof Error ? err.message : String(err);
		}
		if (id !== latest.current) return;
		setLoading(false);
		if (!page) {
			setFailed(error ?? "");
			return;
		}
		const incoming = page.items;
		setItems((prev) => (next ? [...prev, ...incoming.filter((i) => !prev.some((p) => p.name === i.name))] : incoming));
		setCursor(page.nextCursor);
	};

	useEffect(() => {
		const timer = setTimeout(() => void run(query), query ? 350 : 0);
		return () => clearTimeout(timer);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [query]);

	return (
		<div className="min-h-0 flex-1 overflow-y-auto">
			<div className="mx-auto max-w-3xl animate-rise space-y-4 p-4 @3xl:p-8">
				<div className="flex items-center gap-2">
					<Store className="size-5 text-ink-300" />
					<h2 className="font-display text-lg font-semibold">{t("title")}</h2>
					<div className="flex-1" />
					<Button variant="ghost" onClick={onClose}>
						{t("close")}
					</Button>
				</div>
				<p className="text-sm text-ink-400">{t("subtitle")}</p>
				<div className="relative">
					<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-500" />
					<Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("search")} className="pl-9" />
				</div>
				<p className="rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2 text-xs text-amber-200">{t("trust")}</p>

				{failed !== null && (
					<div className="flex items-center gap-2 rounded-lg border border-rose-400/40 bg-rose-400/5 px-3 py-2 text-sm text-rose-300">
						<span className="min-w-0 flex-1 break-words">{t("failed", { message: failed })}</span>
						<Button variant="outline" onClick={() => void run(query)}>
							{t("retry")}
						</Button>
					</div>
				)}

				{loading && items.length === 0 ? (
					<p className="flex items-center gap-2 py-6 text-sm text-ink-500">
						<LoaderCircle className="size-4 animate-spin" /> {t("loading")}
					</p>
				) : items.length === 0 && failed === null ? (
					<Empty icon={<Store className="size-5" />} title={t("empty")} />
				) : (
					<ul className="space-y-2">
						{items.map((item) => (
							<li key={item.name} className="rounded-xl border hairline bg-ink-900/60 p-3">
								<div className="flex flex-wrap items-center gap-2">
									<span className="font-display text-sm font-semibold text-ink-100">{item.title ?? item.suggestedName}</span>
									{item.version && <span className="text-xs text-ink-500">v{item.version}</span>}
									{item.installed && (
										<Badge tone="sky">
											<CircleCheck className="mr-1 inline size-3" />
											{t("installed")}
										</Badge>
									)}
									{item.websiteUrl && /^https?:\/\//.test(item.websiteUrl) && (
										<a href={item.websiteUrl} target="_blank" rel="noreferrer" className="text-ink-500 hover:text-ink-100" aria-label={item.websiteUrl} title={item.websiteUrl}>
											<ExternalLink className="size-3.5" />
										</a>
									)}
								</div>
								<div className="truncate font-mono text-xs text-ink-500" title={item.name}>
									{item.name}
								</div>
								{item.description && <p className="mt-1 line-clamp-3 text-sm text-ink-300">{item.description}</p>}
								<div className="mt-2 space-y-2">
									{item.options.map((o, i) => {
										const keys = (o.inputs ?? []).filter((x) => x.required).map((x) => x.key);
										return (
											<div key={`${o.label}:${i}`} className="flex items-center gap-2">
												<Badge tone="ember">{o.spec.type === "http" ? "HTTP" : "STDIO"}</Badge>
												<span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-400" title={o.spec.url ?? [o.spec.command, ...(o.spec.args ?? [])].join(" ")}>
													{o.label} · {o.spec.url ?? [o.spec.command, ...(o.spec.args ?? [])].join(" ")}
												</span>
												{keys.length > 0 && (
													<span className="flex shrink-0 items-center gap-1 text-xs text-ink-500" title={t("needs", { keys: keys.join(", ") })}>
														<KeyRound className="size-3" /> {keys.length}
													</span>
												)}
												<Button variant={item.installed ? "outline" : "primary"} onClick={() => onPick(item, o)}>
													<Download className="size-4" /> {t("install")}
												</Button>
											</div>
										);
									})}
								</div>
							</li>
						))}
					</ul>
				)}
				{cursor && items.length > 0 && (
					<div className="flex justify-center">
						<Button variant="outline" disabled={loading} onClick={() => void run(query, cursor)}>
							{loading ? <LoaderCircle className="size-4 animate-spin" /> : null} {t("loadMore")}
						</Button>
					</div>
				)}
			</div>
		</div>
	);
}
