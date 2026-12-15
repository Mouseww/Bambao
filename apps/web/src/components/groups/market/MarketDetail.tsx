import { THINKING_LEVELS, type ThinkingLevel } from "@bambao/protocol";
import { AlertTriangle, Flag, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { relativeTime, useT } from "../../../lib/i18n.ts";
import { usePrefs } from "../../../lib/prefs.ts";
import { openExternal } from "../../../lib/links.ts";
import { toast } from "../../../lib/store.ts";
import { Button, Dialog, Input } from "../../ui.tsx";
import { type Bot, groupsApi } from "../api.ts";
import { BotTile, RUNTIME_LABEL } from "../BotTile.tsx";
import { countAdd, failText, getMarketBot, type MarketDetail as Detail, type MarketSummary, nameTaken, reportBot, suggestName } from "./market-api.ts";
import { K } from "./market-copy.ts";
import { S } from "../copy-solo.ts";
import { openChat } from "../SoloChat.tsx";

interface MarketDetailProps {
	summary: MarketSummary;
	/** The local member library, for name clashes and the "already added" state. */
	bots: Bot[];
	onClose: () => void;
}

/** One market member: who made it, the whole persona, and the button that copies it into the member library. */
export function MarketDetail({ summary, bots, onClose }: MarketDetailProps) {
	const t = useT(K);
	const lang = usePrefs((s) => s.lang);
	const so = useT(S);
	const [detail, setDetail] = useState<Detail | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const [renaming, setRenaming] = useState<string | null>(null);
	const [reporting, setReporting] = useState(false);
	const [reason, setReason] = useState("");
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		let alive = true;
		setDetail(null);
		setFailed(null);
		void getMarketBot(summary.id).then((r) => {
			if (!alive) return;
			if (r.ok) setDetail(r.data);
			else setFailed(failText(t, r));
		});
		return () => {
			alive = false;
		};
	}, [summary.id, t]);

	const have = bots.some((b) => !b.trial && b.market?.id === summary.id);
	const mineLib = bots.find((b) => !b.trial && b.market?.id === summary.id);

	/** Starts a read-only chat with a throwaway copy; nothing is added to the member library unless the user keeps it. */
	const tryIt = async () => {
		if (!detail || busy) return;
		setBusy(true);
		const left = bots.find((b) => b.trial && b.market?.id === detail.id);
		const made =
			left ??
			(
				await groupsApi.saveBot({
					name: `${detail.name.replace(/[@\s]+/g, "").slice(0, 18)}（试聊）`,
					intro: detail.intro,
					persona: detail.persona,
					trial: true,
					...(detail.runtime !== "pi" ? { runtime: detail.runtime } : {}),
					...(detail.thinking && THINKING_LEVELS.includes(detail.thinking as ThinkingLevel) ? { thinking: detail.thinking as ThinkingLevel } : {}),
					...(detail.hue !== null ? { hue: detail.hue } : {}),
					...(detail.image ? { image: detail.image } : {}),
					market: { id: detail.id, version: detail.version, mine: false },
				})
			)?.bot;
		const chat = made ? await groupsApi.direct(made.id) : undefined;
		setBusy(false);
		if (!chat) return toast(so("tryFailed"), "error");
		openChat({ groupId: chat.group.id });
	};
	const d = detail ?? { ...summary, persona: "", thinking: null, note: "", updatedAt: "", origin: null };
	const byName = summary.author?.nickname ?? summary.source?.name.split(/[\s(/（]/)[0];

	const create = async (name: string): Promise<boolean> => {
		if (!detail) return false;
		setBusy(true);
		const r = await groupsApi.saveBot({
			name,
			intro: detail.intro,
			persona: detail.persona,
			...(detail.runtime !== "pi" ? { runtime: detail.runtime } : {}),
			...(detail.thinking && THINKING_LEVELS.includes(detail.thinking as ThinkingLevel) ? { thinking: detail.thinking as ThinkingLevel } : {}),
			...(detail.hue !== null ? { hue: detail.hue } : {}),
			...(detail.image ? { image: detail.image } : {}),
			market: { id: detail.id, version: detail.version, mine: false },
		});
		setBusy(false);
		if (!r) {
			toast(t("addFailed"), "error");
			return false;
		}
		countAdd(detail.id);
		toast(t("added", { name: r.bot.name }), "info");
		return true;
	};

	const add = () => {
		if (!detail || busy) return;
		if (nameTaken(bots, detail.name)) return setRenaming(suggestName(detail.name, byName));
		void create(detail.name);
	};

	const send = async () => {
		if (!reason.trim()) return;
		const r = await reportBot(summary.id, reason.trim());
		if (!r.ok) return toast(failText(t, r), "error");
		toast(t("reportSent"), "info");
		setReporting(false);
		setReason("");
	};

	const rt = RUNTIME_LABEL[d.runtime];
	return (
		<aside className="absolute inset-y-0 right-0 z-10 flex w-[440px] max-w-full flex-col border-l border-ink-700 bg-pop shadow-[-20px_0_60px_-20px_rgba(0,0,0,0.6)]">
			<div className="flex items-start gap-3.5 border-b hairline px-5 pt-[18px] pb-3">
				<BotTile bot={{ name: d.name, image: d.image ?? undefined, hue: d.hue ?? undefined, runtime: d.runtime }} size="xl" />
				<div className="min-w-0 flex-1">
					<h3 className="font-display text-lg font-semibold text-ink-100">{d.name}</h3>
					<div className="mt-0.5 text-xs text-ink-500">
						{summary.anonymous ? t("anonymousBy") : summary.author ? t("sharedBy", { name: summary.author.nickname }) : t("collectedBy", { name: summary.source?.name ?? "" })} · {t("adds", { n: summary.adds })}
					</div>
					<p className="mt-1.5 text-xs text-ink-300">{d.intro}</p>
				</div>
				<button type="button" onClick={onClose} aria-label={t("close")} className="-mt-1 -mr-1.5 shrink-0 rounded-full p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100">
					<X className="size-4" />
				</button>
			</div>

			<div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 py-3.5">
				{failed && <p className="text-sm text-rose-400">{failed}</p>}
				{d.runtime !== "pi" && (
					<div className="flex items-start gap-2 rounded-xl border border-ember-400/30 bg-ember-500/[0.07] px-3 py-2.5 text-xs text-ember-200">
						<AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
						<span>{t("runtimeWarn", { rt })}</span>
					</div>
				)}
				{summary.source && d.origin && (
					<div className="rounded-xl border border-ink-800 bg-ink-900 px-3.5 py-3 text-[12.5px]">
						<dl className="grid grid-cols-[64px_1fr] gap-x-3 gap-y-1.5">
							<dt className="text-ink-500">{t("origin")}</dt>
							<dd className="text-ink-200">{summary.source.name}</dd>
							{d.origin.author && (
								<>
									<dt className="text-ink-500">{t("originAuthor")}</dt>
									<dd className="text-ink-200">{d.origin.author}</dd>
								</>
							)}
							{d.origin.license && (
								<>
									<dt className="text-ink-500">{t("license")}</dt>
									<dd className="text-ink-200">{t("licenseKept", { license: d.origin.license })}</dd>
								</>
							)}
						</dl>
					</div>
				)}
				<div>
					<div className="mb-1.5 font-mono text-[11px] tracking-wide text-ink-500 uppercase">{t("persona")}</div>
					<div className="rounded-xl border border-ink-800 bg-ink-900 px-3.5 py-3 text-[12.5px] leading-[1.7] whitespace-pre-wrap text-ink-200">{detail ? detail.persona : "…"}</div>
				</div>
				<dl className="grid grid-cols-[76px_1fr] gap-x-3 gap-y-1.5 text-[12.5px]">
					<dt className="text-ink-500">{t("runtime")}</dt>
					<dd className="text-ink-200">{rt}</dd>
					<dt className="text-ink-500">{t("model")}</dt>
					<dd className="text-ink-200">{t("ownModel")}</dd>
					{d.thinking && d.runtime === "pi" && (
						<>
							<dt className="text-ink-500">{t("thinking")}</dt>
							<dd className="text-ink-200">{t("thinkingRec", { v: d.thinking })}</dd>
						</>
					)}
					{detail && (
						<>
							<dt className="text-ink-500">{t("lastUpdate")}</dt>
							<dd className="text-ink-200">
								{relativeTime(detail.updatedAt, lang)}
								{detail.note && ` · ${detail.note}`}
							</dd>
						</>
					)}
				</dl>
				{summary.source && <p className="text-xs text-ink-500">{t("collectedNote")}</p>}
			</div>

			{reporting && (
				<div className="flex items-center gap-2 border-t hairline px-5 py-2.5">
					<Input value={reason} maxLength={500} placeholder={t("reportAsk")} onChange={(e) => setReason(e.target.value)} autoFocus />
					<Button variant="outline" disabled={!reason.trim()} onClick={() => void send()}>
						{t("reportSend")}
					</Button>
				</div>
			)}
			<div className="flex items-center gap-2 border-t hairline px-5 py-3">
				<button type="button" onClick={() => setReporting((v) => !v)} className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-ink-500 hover:text-ink-200">
					<Flag className="size-3.5" />
					{t("report")}
				</button>
				{d.origin?.url && (
					<button type="button" onClick={() => openExternal(d.origin!.url!)} className="rounded-md px-2 py-1 text-xs text-ink-400 hover:text-ink-100">
						{t("openOrigin")}
					</button>
				)}
				<span className="flex-1" />
				{have ? (
					<>
						<span className="text-xs text-moss-400">{t("haveIt")}</span>
						{mineLib && (
							<Button variant="outline" onClick={() => openChat({ botId: mineLib.id })}>
								{so("paletteTalk", { name: mineLib.name })}
							</Button>
						)}
					</>
				) : (
					<>
					<Button variant="outline" disabled={!detail || busy} onClick={() => void tryIt()}>
						{so("tryChat")}
					</Button>
					<Button variant="primary" disabled={!detail || busy} onClick={add}>
						<Plus className="size-3.5" />
						{t("add")}
					</Button>
					</>
				)}
			</div>

			{renaming !== null && detail && (
				<RenameDialog
					name={detail.name}
					initial={renaming}
					bots={bots}
					image={detail.image ?? undefined}
					hue={detail.hue ?? undefined}
					runtime={detail.runtime}
					onCancel={() => setRenaming(null)}
					onPick={async (name) => {
						if (await create(name)) setRenaming(null);
					}}
				/>
			)}
		</aside>
	);
}

function RenameDialog({ name, initial, bots, image, hue, runtime, onCancel, onPick }: { name: string; initial: string; bots: Bot[]; image?: string; hue?: number; runtime: Bot["runtime"]; onCancel: () => void; onPick: (name: string) => void | Promise<void> }) {
	const t = useT(K);
	const [value, setValue] = useState(initial);
	const clean = value.replace(/[@\s]/g, "");
	const taken = nameTaken(bots, clean);
	return (
		<Dialog title={t("renameTitle")} onClose={onCancel}>
			<p className="-mt-1 text-sm text-ink-300">{t("renameBody", { name })}</p>
			<div className="flex items-center gap-3">
				<BotTile bot={{ name: clean || name, image, hue, runtime }} size="lg" />
				<Input value={value} maxLength={24} autoFocus onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Enter" && clean && !taken && void onPick(clean)} />
			</div>
			<p className="text-xs text-ink-500">{taken ? <span className="text-rose-400">{t("renameTaken")}</span> : t("renameHint")}</p>
			<div className="flex justify-end gap-2">
				<Button onClick={onCancel}>{t("cancel")}</Button>
				<Button variant="primary" disabled={!clean || taken} onClick={() => void onPick(clean)}>
					{t("add")}
				</Button>
			</div>
		</Dialog>
	);
}
