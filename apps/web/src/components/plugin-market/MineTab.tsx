import clsx from "clsx";
import { LoaderCircle, Upload } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { Button, Empty } from "../ui.tsx";
import { listMinePlugins, type MinePlugin } from "./api.ts";
import { PM } from "./messages.ts";
import { PluginIcon } from "./parts.tsx";
import { PublishDialog } from "./PublishDialog.tsx";

const STATE_TONE: Record<MinePlugin["state"], string> = {
	pending: "bg-amber-500/10 text-amber-400",
	listed: "bg-moss-400/15 text-moss-400",
	rejected: "bg-rose-500/10 text-rose-400",
	revoked: "bg-rose-500/10 text-rose-400",
	hidden: "bg-ink-850 text-ink-500",
};

/** What the signed-in user has published, with review results; a new version starts from the local folder. */
export function MineTab({ localNames }: { localNames: ReadonlySet<string> }) {
	const t = useT(PM);
	const [items, setItems] = useState<MinePlugin[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [publishing, setPublishing] = useState<MinePlugin | null>(null);

	const load = useCallback(async () => {
		setError(null);
		const r = await listMinePlugins();
		if (r.ok) setItems(r.data.items);
		else {
			setItems([]);
			if (r.code !== "login") setError(r.code === "offline" ? t("offline") : t("loadFailed", { msg: r.message ?? r.code }));
		}
	}, [t]);
	useEffect(() => void load(), [load]);

	if (items === null) {
		return (
			<div className="grid place-items-center py-10 text-ink-500">
				<LoaderCircle className="size-5 animate-spin" />
			</div>
		);
	}
	return (
		<div className="space-y-3">
			{error && <p className="rounded-xl bg-ink-850 px-3 py-2 text-sm text-ink-400">{error}</p>}
			{!items.length && !error && (
				<Empty icon={<Upload className="size-5" />} title={t("mineEmpty")}>
					{t("mineEmptyHint")}
				</Empty>
			)}
			{items.map((p) => (
				<div key={p.name} className="flex items-start gap-3 rounded-xl border hairline p-3.5">
					<PluginIcon icon={p.icon} />
					<div className="min-w-0 flex-1">
						<div className="flex flex-wrap items-center gap-1.5">
							<b className="text-sm">{p.displayName}</b>
							<span className="font-mono text-xs text-ink-500">{p.version}</span>
							<span className={clsx("rounded-md px-1.5 py-px text-[11px]", STATE_TONE[p.state])}>{t(`state_${p.state}`)}</span>
							{p.listedVersion && p.listedVersion !== p.version && <span className="text-xs text-ink-500">{t("online", { v: p.listedVersion })}</span>}
						</div>
						<div className="mt-0.5 text-xs text-ink-500">
							<span className="font-mono">{p.name}</span> · {t("installs", { n: p.installs })}
						</div>
						{p.reviewNote && <p className="mt-1.5 text-xs text-rose-400">{t("reviewNote", { note: p.reviewNote })}</p>}
					</div>
					<Button variant="outline" className="px-2.5 py-1 text-xs" disabled={!localNames.has(p.name)} title={localNames.has(p.name) ? undefined : t("noLocal")} onClick={() => setPublishing(p)}>
						{t("newVersion")}
					</Button>
				</div>
			))}
			{publishing && <PublishDialog name={publishing.name} defaults={{ displayName: publishing.displayName, ...(publishing.icon && !publishing.icon.startsWith("data:") ? { icon: publishing.icon } : {}), after: publishing.version }} onClose={() => setPublishing(null)} onDone={() => void load()} />}
		</div>
	);
}
