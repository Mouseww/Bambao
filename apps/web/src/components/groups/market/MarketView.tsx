import clsx from "clsx";
import { ArrowLeft, Check, Download, Search, Store, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../../../lib/i18n.ts";
import { confirmDialog } from "../../../lib/dialogs.ts";
import { usePrefs } from "../../../lib/prefs.ts";
import { toast } from "../../../lib/store.ts";
import { Button, Empty } from "../../ui.tsx";
import type { Bot } from "../api.ts";
import { BotTile, hueOf, RUNTIME_LABEL } from "../BotTile.tsx";
import { CATEGORIES, failText, type ListQuery, listMarket, listMine, type MarketCategory, type MarketSummary, type MineItem, withdrawMine } from "./market-api.ts";
import { K, type MarketKey } from "./market-copy.ts";
import { MarketDetail } from "./MarketDetail.tsx";

const CAT_KEY: Record<MarketCategory, MarketKey> = { write: "catWrite", research: "catResearch", dev: "catDev", create: "catCreate", work: "catWork", other: "catOther" };

const chip = (on: boolean) => clsx("rounded-full border px-2.5 py-0.5 text-xs whitespace-nowrap", on ? "border-ember-400/50 bg-ember-500/15 text-ember-200" : "border-ink-700 text-ink-400 hover:text-ink-100");

interface MarketViewProps {
	/** The local member library. */
	bots: Bot[];
	onClose: () => void;
}

/** The bot market: browse what others shared and what Bambao collected, open one, add it to the member library. */
export function MarketView({ bots, onClose }: MarketViewProps) {
	const t = useT(K);
	const uiLang = usePrefs((s) => s.lang);
	const [query, setQuery] = useState<ListQuery>({ q: "", category: "all", source: "all", sort: "hot", allLangs: false, offset: 0 });
	const [text, setText] = useState("");
	const [items, setItems] = useState<MarketSummary[]>([]);
	const [next, setNext] = useState<number | null>(null);
	const [state, setState] = useState<"loading" | "ok" | "offline" | "error">("loading");
	const [errorText, setErrorText] = useState("");
	const [open, setOpen] = useState<MarketSummary | null>(null);
	const [mine, setMine] = useState(false);
	const seq = useRef(0);

	// Typing waits a moment before it asks Center.
	useEffect(() => {
		const id = setTimeout(() => setQuery((q) => (q.q === text ? q : { ...q, q: text, offset: 0 })), 300);
		return () => clearTimeout(id);
	}, [text]);

	const load = useCallback(
		async (q: ListQuery) => {
			const mark = ++seq.current;
			if (q.offset === 0) setState("loading");
			const r = await listMarket(q, uiLang);
			if (mark !== seq.current) return;
			if (!r.ok) {
				setState(r.code === "offline" ? "offline" : "error");
				setErrorText(failText(t, r));
				return;
			}
			setItems((cur) => (q.offset === 0 ? r.data.items : [...cur, ...r.data.items]));
			setNext(r.data.next);
			setState("ok");
		},
		[uiLang, t],
	);
	useEffect(() => {
		if (!mine) void load(query);
	}, [query, mine, load]);

	const set = (patch: Partial<ListQuery>) => setQuery((q) => ({ ...q, ...patch, offset: 0 }));
	const have = (id: string) => bots.some((b) => !b.trial && b.market?.id === id);

	return (
		<div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
			<div className="flex h-12 shrink-0 items-center gap-2.5 border-b hairline px-5">
				{mine && (
					<button type="button" onClick={() => setMine(false)} aria-label={t("back")} className="-ml-2 rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100">
						<ArrowLeft className="size-4" />
					</button>
				)}
				<span className="text-sm font-semibold text-ink-100">{mine ? t("mine") : t("title")}</span>
				<span className="hidden min-w-0 flex-1 truncate text-xs text-ink-500 md:block">{!mine && t("subtitle")}</span>
				<span className="flex-1 md:hidden" />
				{!mine && (
					<Button variant="outline" className="h-7 px-3 text-xs" onClick={() => setMine(true)}>
						{t("mine")}
					</Button>
				)}
				<button type="button" onClick={onClose} aria-label={t("close")} className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100">
					<X className="size-4" />
				</button>
			</div>

			{mine ? (
				<MineList />
			) : (
				<>
					<div className="flex shrink-0 flex-wrap items-center gap-2 px-5 pt-3.5 pb-2.5">
						<label className="flex h-8 w-full max-w-[280px] items-center gap-2 rounded-lg border border-ink-700 px-2.5 text-ink-500 focus-within:border-ink-500">
							<Search className="size-3.5 shrink-0" />
							<input value={text} onChange={(e) => setText(e.target.value)} placeholder={t("search")} className="min-w-0 flex-1 bg-transparent text-[13px] text-ink-100 outline-none placeholder:text-ink-500" />
						</label>
						<button type="button" className={chip(query.category === "all")} onClick={() => set({ category: "all" })}>
							{t("all")}
						</button>
						{CATEGORIES.filter((c) => c !== "other").map((c) => (
							<button key={c} type="button" className={chip(query.category === c)} onClick={() => set({ category: c })}>
								{t(CAT_KEY[c])}
							</button>
						))}
						<span className="ml-auto flex overflow-hidden rounded-lg border border-ink-700 text-xs">
							{(["hot", "new"] as const).map((s) => (
								<button key={s} type="button" onClick={() => set({ sort: s })} className={clsx("px-3 py-1", query.sort === s ? "bg-ink-800 text-ink-100" : "text-ink-400 hover:text-ink-100")}>
									{t(s === "hot" ? "hot" : "newest")}
								</button>
							))}
						</span>
					</div>
					<div className="flex shrink-0 flex-wrap items-center gap-1.5 px-5 pb-3">
						{(["all", "collected", "shared"] as const).map((s) => (
							<button key={s} type="button" className={chip(query.source === s)} onClick={() => set({ source: s })}>
								{t(s === "all" ? "srcAll" : s === "collected" ? "srcCollected" : "srcShared")}
							</button>
						))}
						{uiLang === "zh" && (
							<button type="button" className={clsx(chip(query.allLangs), "ml-2")} onClick={() => set({ allLangs: !query.allLangs })}>
								{t("withEnglish")}
							</button>
						)}
					</div>

					<div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
						{state === "loading" && <div className="py-16 text-center text-sm text-ink-500">…</div>}
						{(state === "offline" || state === "error") && (
							<Empty icon={<Store className="size-5" />} title={state === "offline" ? t("offline") : errorText}>
								{state === "offline" && <p className="text-xs text-ink-500">{t("offlineHint")}</p>}
								<Button variant="outline" className="mt-2" onClick={() => void load(query)}>
									{t("retry")}
								</Button>
							</Empty>
						)}
						{state === "ok" && items.length === 0 && <Empty icon={<Store className="size-5" />} title={t("empty")} />}
						{state === "ok" && items.length > 0 && (
							<>
								<div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
									{items.map((m) => (
										<Card key={m.id} m={m} active={open?.id === m.id} have={have(m.id)} onOpen={() => setOpen(m)} />
									))}
								</div>
								{next !== null && (
									<div className="mt-4 text-center">
										<Button variant="outline" onClick={() => setQuery((q) => ({ ...q, offset: next }))}>
											{t("more")}
										</Button>
									</div>
								)}
							</>
						)}
					</div>
				</>
			)}
			{open && !mine && <MarketDetail summary={open} bots={bots} onClose={() => setOpen(null)} />}
		</div>
	);
}

function Card({ m, active, have, onOpen }: { m: MarketSummary; active: boolean; have: boolean; onOpen: () => void }) {
	const t = useT(K);
	return (
		<button type="button" onClick={onOpen} className={clsx("flex flex-col gap-2 rounded-xl border bg-ink-900 p-2 text-left transition-colors hover:border-ink-600", active ? "border-ember-400/60 shadow-[0_0_0_1px_rgba(255,122,47,0.25)]" : "border-ink-800")}>
				<span className="grid h-[92px] place-items-center rounded-lg" style={{ background: `linear-gradient(135deg, hsl(${hueOf({ name: m.name, hue: m.hue ?? undefined })} 40% 24%), hsl(${hueOf({ name: m.name, hue: m.hue ?? undefined })} 40% 16%))` }}>
					<span className="scale-[1.4]">
						<BotTile bot={{ name: m.name, image: m.image ?? undefined, hue: m.hue ?? undefined, runtime: m.runtime }} size="xl" badge={false} />
					</span>
				</span>
				<span className="flex items-center gap-2 px-1.5">
					<span className="text-sm font-semibold text-ink-100">{m.name}</span>
					<span className="flex-1" />
				{m.featured && <span className="rounded-full border border-ember-400/50 bg-ember-500/10 px-2 py-px text-[11px] text-ember-200">{t("featured")}</span>}
				{have && (
					<span className="inline-flex items-center gap-1 text-[11px] text-moss-400">
						<Check className="size-3" />
						{t("haveIt")}
					</span>
				)}
			</span>
			<span className="line-clamp-2 min-h-[38px] px-1.5 text-[12.5px] text-ink-400">{m.intro}</span>
				<span className="flex items-center gap-2 px-1.5 pb-1 text-[11.5px] text-ink-500">
				<span className="min-w-0 flex-1 truncate">{m.anonymous ? t("anonymousBy") : m.author ? m.author.nickname : t("collectedBy", { name: m.source?.name.split(/[\s(/（]/)[0] ?? "" })}</span>
				{m.runtime !== "pi" && <span className="rounded border border-ink-700 px-1.5 font-mono text-[10.5px] text-ink-300">{RUNTIME_LABEL[m.runtime]}</span>}
				{m.lang !== "zh" && <span className="rounded border border-ink-700 px-1.5 font-mono text-[10.5px] text-ink-400">{t("english")}</span>}
				<span className="inline-flex items-center gap-1">
					<Download className="size-3" />
					{m.adds}
				</span>
			</span>
		</button>
	);
}

/** The members this person shared, with where each stands in review. */
function MineList() {
	const t = useT(K);
	const [items, setItems] = useState<MineItem[] | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const load = useCallback(async () => {
		const r = await listMine();
		if (r.ok) {
			setItems(r.data.items);
			setFailed(null);
		} else setFailed(failText(t, r));
	}, [t]);
	useEffect(() => {
		void load();
	}, [load]);

	const withdraw = async (m: MineItem) => {
		if (!(await confirmDialog(t("withdrawAsk", { name: m.name })))) return;
		const r = await withdrawMine(m.id);
		if (!r.ok) return toast(failText(t, r), "error");
		toast(t("withdrawn"), "info");
		void load();
	};

	if (failed) return <div className="py-16 text-center text-sm text-ink-400">{failed}</div>;
	if (!items) return <div className="py-16 text-center text-sm text-ink-500">…</div>;
	if (!items.length)
		return (
			<Empty icon={<Store className="size-5" />} title={t("mineEmpty")}>
				<p className="text-xs text-ink-500">{t("mineHint")}</p>
			</Empty>
		);
	return (
		<ul className="min-h-0 flex-1 space-y-2 overflow-y-auto px-5 py-4">
			{items.map((m) => (
				<li key={m.id} className="flex items-center gap-3 rounded-xl border border-ink-800 bg-ink-900 px-3.5 py-3">
					<BotTile bot={{ name: m.name, image: m.image ?? undefined, hue: m.hue ?? undefined }} size="lg" badge={false} />
					<span className="min-w-0 flex-1">
						<span className="block text-sm text-ink-100">{m.name}</span>
						<StateLine m={m} />
					</span>
					{m.state !== "hidden" && (
						<Button className="h-7 px-3 text-xs" onClick={() => void withdraw(m)}>
							{t("withdraw")}
						</Button>
					)}
				</li>
			))}
		</ul>
	);
}

function StateLine({ m }: { m: MineItem }) {
	const t = useT(K);
	if (m.state === "pending") return <span className="block text-xs text-ember-200">{m.listedVersion > 0 ? t("stUpdatePending") : t("stPending")}</span>;
	if (m.state === "listed") return <span className="block text-xs text-moss-400">{t("stListed", { n: m.adds })}</span>;
	if (m.state === "hidden") return <span className="block text-xs text-ink-500">{t("stHidden")}</span>;
	return (
		<span className="block text-xs text-rose-400">
			{t("stRejected")}
			{m.rejectNote ? ` · ${t("stRejectedWhy", { why: m.rejectNote })}` : ""}
		</span>
	);
}
