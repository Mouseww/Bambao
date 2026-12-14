import { AlertTriangle, Check, Clock } from "lucide-react";
import { useEffect, useState } from "react";
import { useT } from "../../../lib/i18n.ts";
import { listMine, type MineItem } from "./market-api.ts";
import { K } from "./market-copy.ts";

/** Where a shared member stands in the market: in review, listed, turned down (with the reason) or withdrawn. Quiet when Center cannot be reached. */
export function MarketStatus({ marketId, refreshKey }: { marketId: string; refreshKey?: unknown }) {
	const t = useT(K);
	const [item, setItem] = useState<MineItem | null>(null);
	useEffect(() => {
		let alive = true;
		void listMine().then((r) => {
			if (alive && r.ok) setItem(r.data.items.find((m) => m.id === marketId) ?? null);
		});
		return () => {
			alive = false;
		};
	}, [marketId, refreshKey]);
	if (!item) return null;

	const tone = item.state === "listed" ? "ok" : item.state === "rejected" ? "bad" : item.state === "hidden" ? "mute" : "wait";
	const text =
		item.state === "pending" ? (item.listedVersion > 0 ? t("stUpdatePending") : t("stPending")) : item.state === "listed" ? t("stListed", { n: item.adds }) : item.state === "hidden" ? t("stHidden") : t("stRejected");
	const cls = { ok: "border-moss-400/35 bg-moss-400/[0.07] text-moss-400", bad: "border-rose-400/35 bg-rose-400/[0.07] text-rose-400", wait: "border-ember-400/35 bg-ember-400/[0.07] text-ember-200", mute: "border-ink-700 text-ink-500" }[tone];
	const Icon = tone === "ok" ? Check : tone === "bad" ? AlertTriangle : Clock;
	return (
		<div className={`rounded-xl border px-3 py-2 text-[12.5px] ${cls}`}>
			<span className="flex items-center gap-2">
				<Icon className="size-3.5 shrink-0" />
				{text}
			</span>
			{item.state === "rejected" && item.rejectNote && <span className="mt-1 block pl-[22px] text-xs text-ink-300">{t("stRejectedWhy", { why: item.rejectNote })}</span>}
		</div>
	);
}
