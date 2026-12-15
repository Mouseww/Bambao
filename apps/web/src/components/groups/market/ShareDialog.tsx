import clsx from "clsx";
import { AlertTriangle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { loadCenter, useCenter } from "../../../lib/center.ts";
import { useT } from "../../../lib/i18n.ts";
import { toast } from "../../../lib/store.ts";
import { Button, Dialog, Field, Input } from "../../ui.tsx";
import { type Bot, groupsApi } from "../api.ts";
import { sharedPersona } from "../shapes.ts";
import { BotTile, RUNTIME_LABEL } from "../BotTile.tsx";
import { CATEGORIES, failText, findSecrets, type MarketCategory, listMine, sharePayload, shareNew, shareUpdate } from "./market-api.ts";
import { K, type MarketKey } from "./market-copy.ts";

const CAT_KEY: Record<MarketCategory, MarketKey> = { write: "catWrite", research: "catResearch", dev: "catDev", create: "catCreate", work: "catWork", other: "catOther" };
const MAX_IMAGE = 200 * 1024;

interface ShareDialogProps {
	/** A saved member. */
	bot: Bot;
	onClose: () => void;
	/** Called after Center took the share, with the member as saved. */
	onShared: (bot: Bot) => void;
}

/** What will be public, what will not, and a category: the last look before a member goes to the market. */
export function ShareDialog({ bot: full, onClose, onShared }: ShareDialogProps) {
	// The current assignment stays private: only rules and the standing job are shared.
	const bot = useMemo(() => ({ ...full, persona: sharedPersona(full) }), [full]);
	const t = useT(K);
	const nick = useCenter((s) => s.status?.user?.nickname);
	const [category, setCategory] = useState<MarketCategory>("other");
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);
	const updating = bot.market?.mine === true;
	const marketId = updating ? bot.market?.id : undefined;
	const [anonymous, setAnonymous] = useState<boolean | null>(updating ? null : false);
	const [loadFailed, setLoadFailed] = useState(false);
	useEffect(() => {
		if (!marketId) return;
		let active = true;
		void listMine().then((result) => {
			if (!active) return;
			const item = result.ok && result.data.items.find((item) => item.id === marketId);
			if (item) setAnonymous(item.anonymous ?? false);
			else setLoadFailed(true);
		});
		return () => { active = false; };
	}, [marketId]);
	useEffect(() => {
		if (!useCenter.getState().status) void loadCenter();
	}, []);

	const hits = useMemo(() => findSecrets(`${bot.name}\n${bot.intro}\n${bot.persona}`), [bot]);
	const personaHits = useMemo(() => findSecrets(bot.persona), [bot.persona]);
	const imageTooBig = (bot.image?.length ?? 0) > MAX_IMAGE;
	const blocked = hits.length > 0 || imageTooBig || !bot.persona.trim();

	const submit = async () => {
		if (busy || blocked || anonymous === null) return;
		setBusy(true);
		const payload = sharePayload(bot, category, note);
		const r = updating && bot.market ? await shareUpdate(bot.market.id, payload, anonymous) : await shareNew(payload, anonymous);
		if (!r.ok) {
			setBusy(false);
			return toast(failText(t, r), "error");
		}
		const saved = await groupsApi.saveBot({ ...bot, market: { id: r.data.id, version: r.data.version, mine: true } });
		setBusy(false);
		toast(t("sharedWait"), "info");
		onShared(saved?.bot ?? { ...bot, market: { id: r.data.id, version: r.data.version, mine: true } });
		onClose();
	};

	return (
		<Dialog title={updating ? t("shareUpdateTitle") : t("shareTitle")} onClose={onClose}>
			<div className="rounded-xl border border-ink-800 bg-ink-900 p-3">
				<div className="mb-2.5 flex items-center gap-3">
					<BotTile bot={bot} size="lg" />
					<span className="min-w-0">
						<span className="block text-sm font-semibold text-ink-100">{bot.name}</span>
						<span className="block truncate text-xs text-ink-500">{bot.intro}</span>
					</span>
				</div>
				<div className="mb-1 font-mono text-[11px] tracking-wide text-ink-500 uppercase">{t("willPublic")}</div>
				<div className="max-h-40 overflow-y-auto rounded-lg border border-ink-700 bg-ink-950 px-2.5 py-2 text-xs leading-relaxed whitespace-pre-wrap text-ink-200">
					<Highlighted text={bot.persona} hits={personaHits} />
				</div>
				{hits.length > 0 && (
					<div className="mt-2 flex items-start gap-2 text-xs text-rose-400">
						<AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
						<span>{t("secretFound", { hits: hits.map((h) => h.label).join("、") })}</span>
					</div>
				)}
				{imageTooBig && (
					<div className="mt-2 flex items-start gap-2 text-xs text-rose-400">
						<AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
						<span>{t("imageTooBig")}</span>
					</div>
				)}
			</div>

			<dl className="grid grid-cols-[76px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
				<dt className="text-ink-500">{t("runtime")}</dt>
				<dd className="text-ink-200">{RUNTIME_LABEL[bot.runtime ?? "pi"]}</dd>
				{(bot.runtime ?? "pi") === "pi" && bot.thinking && (
					<>
						<dt className="text-ink-500">{t("thinking")}</dt>
						<dd className="text-ink-200">{bot.thinking}</dd>
					</>
				)}
				{(bot.model || bot.modeId) && (
					<>
						<dt className="text-ink-500">{t("wontShare")}</dt>
						<dd className="text-ink-500">
							{bot.model && <span className="mr-3 line-through">{t("noModel", { m: bot.model.id })}</span>}
							{bot.modeId && <span className="line-through">{t("noMode")}</span>}
							<span className="mt-0.5 block text-xs no-underline">{t("ownModelNote")}</span>
						</dd>
					</>
				)}
			</dl>

			<Field label={t("category")}>
				<div className="flex flex-wrap gap-1.5">
					{CATEGORIES.map((c) => (
						<button key={c} type="button" onClick={() => setCategory(c)} className={clsx("rounded-full border px-2.5 py-0.5 text-xs", c === category ? "border-ember-400/50 bg-ember-500/15 text-ember-200" : "border-ink-700 text-ink-400 hover:text-ink-100")}>
							{t(CAT_KEY[c])}
						</button>
					))}
				</div>
			</Field>
			<Field label={t("note")}>
				<Input value={note} maxLength={200} placeholder={t("notePh")} onChange={(e) => setNote(e.target.value)} />
			</Field>
			<label className="flex cursor-pointer items-center gap-2 text-sm text-ink-200">
				<input type="checkbox" className="size-4 accent-ember-400" checked={anonymous === true} disabled={busy || anonymous === null} onChange={(event) => setAnonymous(event.target.checked)} />
				{t("anonymous")}
			</label>
			<p className="text-xs leading-relaxed text-ink-500">
				{loadFailed ? t("visibilityError") : anonymous === null ? "…" : anonymous ? t("anonymousHint") : nick ? t("afterReview", { nick }) : t("afterReviewAnon")}
				<br />
				<span className="text-ink-300">{t("costNote")}</span>
			</p>
			<div className="flex items-center justify-end gap-2">
				<Button onClick={onClose}>{t("cancel")}</Button>
				<Button variant="primary" disabled={busy || blocked || anonymous === null} onClick={() => void submit()}>
					{t("share")}
				</Button>
			</div>
		</Dialog>
	);
}

/** The text with the spans that look like secrets marked. */
function Highlighted({ text, hits }: { text: string; hits: { start: number; end: number }[] }) {
	if (!hits.length) return <>{text}</>;
	const parts: React.ReactNode[] = [];
	let at = 0;
	hits.forEach((h, i) => {
		if (h.start < at) return;
		parts.push(text.slice(at, h.start));
		parts.push(
			<mark key={i} className="rounded-sm border-b border-rose-400 bg-rose-500/20 px-0.5 text-rose-200">
				{text.slice(h.start, h.end)}
			</mark>,
		);
		at = h.end;
	});
	parts.push(text.slice(at));
	return <>{parts}</>;
}
