import { type ModeSummary, THINKING_LEVELS, type ThinkingLevel } from "@bambao/protocol";
import { Share2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { confirmDialog } from "../../lib/dialogs.ts";
import { useT } from "../../lib/i18n.ts";
import { pluginCall, toast, useStore } from "../../lib/store.ts";
import { DefaultModelLink, useDefaultModel } from "../DefaultModelNote.tsx";
import { Button, Dialog, Field, Input, Select, Textarea } from "../ui.tsx";
import { type Bot, type BotRuntime, type GroupAccess, groupsApi } from "./api.ts";
import { BOT_SHAPES, type BotShape, joinParts, type PersonaParts } from "./shapes.ts";
import { fileToAvatar } from "./avatar-image.ts";
import { BotTile, HUES, ShapeFace, shapeOf } from "./BotTile.tsx";
import { S } from "./copy-solo.ts";
import { C } from "./copy.ts";
import { K } from "./market/market-copy.ts";
import { MarketStatus } from "./market/MarketStatus.tsx";
import { ShareDialog } from "./market/ShareDialog.tsx";
import { M } from "./messages.ts";

interface BotEditorProps {
	/** Undefined: a new bot. */
	bot?: Bot;
	onClose: () => void;
	onSaved?: (bot: Bot) => void;
}

type PartKey = keyof PersonaParts;
const PART_KEYS: ["rules" | "duty" | "task", "partsRules" | "partsDuty" | "partsTask", "partsRulesHint" | "partsDutyHint" | "partsTaskHint", number][] = [
	["rules", "partsRules", "partsRulesHint", 2],
	["duty", "partsDuty", "partsDutyHint", 4],
	["task", "partsTask", "partsTaskHint", 2],
];
/** A bot made before the split keeps its whole persona as the standing job. */
const partsOf = (d: Partial<Bot>): PersonaParts => d.parts ?? (d.persona ? { duty: d.persona } : {});

/** Create or edit one bot: face, name, intro, persona and model. */
export function BotEditor({ bot, onClose, onSaved }: BotEditorProps) {
	const t = useT(M);
	const c = useT(C);
	const pickFile = useRef<HTMLInputElement>(null);
	const models = useStore((s) => s.models);
	const [draft, setDraft] = useState<Partial<Bot>>(bot ?? { name: "", intro: "", persona: "" });
	const [busy, setBusy] = useState(false);
	const [modes, setModes] = useState<ModeSummary[]>([]);
		const k = useT(K);
	const so = useT(S);
	/** The member as last written to disk; its market link tells whether it was shared. */
	const [saved, setSaved] = useState<Bot | undefined>(bot);
	const [sharing, setSharing] = useState<Bot | null>(null);
	const [statusKey, setStatusKey] = useState(0);
	useEffect(() => {
		void pluginCall<{ modes: ModeSummary[] }>("modes", "list").then((r) => r && setModes(r.modes));
	}, []);
		const patch = (p: Partial<Bot>) => setDraft((d) => ({ ...d, ...p }));
	/** An edit to one of the three persona parts; `persona` is kept as them joined, so saving and sharing checks keep working. */
	const patchPart = (key: PartKey, value: string) =>
		setDraft((d) => {
			const parts = { ...partsOf(d), [key]: value };
			return { ...d, parts, persona: joinParts(parts) };
		});
	// Levels the chosen model offers (all of them when the model is the default or does not say).
	const chosen = draft.model ? models.find((m) => m.provider === draft.model?.provider && m.id === draft.model?.id) : undefined;
	const levels = chosen?.thinkingLevels?.length ? chosen.thinkingLevels : THINKING_LEVELS;
	const defaultModel = useDefaultModel("groups");
	const modelKey = draft.model ? `${draft.model.provider}\u0000${draft.model.id}` : "";

	const upload = async (file: File | undefined) => {
		if (!file) return;
		try {
			patch({ image: await fileToAvatar(file) });
		} catch {
			toast(c("avatarBad"), "error");
		}
	};

	/** Writes the draft; a new member gets its id here, so a later save (or a share) edits the same one. */
	const persist = async (): Promise<Bot | undefined> => {
		const r = await groupsApi.saveBot({ ...draft, image: draft.image ?? "", access: draft.access ?? null, id: saved?.id });
		if (!r) {
			toast(t("failedAction"), "error");
			return undefined;
		}
		setSaved(r.bot);
		return r.bot;
	};

	const save = async () => {
		if (busy || !draft.name?.trim()) return;
		setBusy(true);
		const b = await persist();
		setBusy(false);
		if (!b) return;
		onSaved?.(b);
		onClose();
	};

	const startShare = async () => {
		if (busy || !draft.name?.trim() || !draft.persona?.trim()) return;
		setBusy(true);
		const b = await persist();
		setBusy(false);
		if (b) setSharing(b);
	};

	const remove = async () => {
		if (!bot || !(await confirmDialog(t("deleteBotConfirm", { name: bot.name }), { danger: true }))) return;
		if (await groupsApi.removeBot(bot.id)) onClose();
	};

	return (
		<>
		<Dialog title={bot ? t("editBot") : t("newBot")} onClose={onClose}>
			{saved?.market?.mine && <MarketStatus marketId={saved.market.id} refreshKey={statusKey} />}
			<Field label={t("avatar")} hint={c("avatarHint")}>
				<div className="flex items-center gap-4">
					<BotTile bot={{ name: draft.name || "?", image: draft.image, hue: draft.hue, runtime: draft.runtime, shape: draft.shape }} size="xl" />
					<div className="min-w-0 space-y-2">
						<input ref={pickFile} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ""; }} />
						<div className="flex gap-2">
							<Button variant="outline" className="h-7 px-3 text-xs" onClick={() => pickFile.current?.click()}>
								{c("avatarUpload")}
							</Button>
							{draft.image && (
								<Button className="h-7 px-3 text-xs" onClick={() => patch({ image: undefined })}>
									{c("avatarRemove")}
								</Button>
							)}
						</div>
						{!draft.image && (
								<div className="flex flex-wrap items-center gap-1.5">
									<span className="mr-1 text-xs text-ink-500">{so("shapeLabel")}</span>
									{BOT_SHAPES.map((sh: BotShape) => (
										<button key={sh} type="button" onClick={() => patch({ shape: sh })} aria-label={sh} className={"grid size-8 place-items-center rounded-lg border " + (shapeOf({ name: draft.name || "?", shape: draft.shape }) === sh ? "border-ember-400 bg-ember-500/10" : "border-ink-700")} style={{ color: `hsl(${draft.hue ?? 268} 62% 60%)` }}>
											<span className="block size-5">
												<ShapeFace shape={sh} />
											</span>
										</button>
									))}
								</div>
							)}
							{!draft.image && (
								<div className="flex flex-wrap items-center gap-1.5">
									<span className="mr-1 text-xs text-ink-500">{c("avatarColor")}</span>
								{HUES.map((h) => (
									<button key={h} type="button" onClick={() => patch({ hue: h })} aria-label={String(h)} className={"size-5 rounded-full border-2 " + (draft.hue === h ? "border-ink-100" : "border-transparent")} style={{ background: `hsl(${h} 55% 50%)` }} />
								))}
							</div>
						)}
					</div>
				</div>
			</Field>
			<Field label={t("name")} hint={t("nameHint")}>
				<Input value={draft.name ?? ""} maxLength={24} onChange={(e) => patch({ name: e.target.value.replace(/[@\s]/g, "") })} autoFocus={!bot} />
			</Field>
			<Field label={t("intro")} hint={t("introHint")}>
				<Input value={draft.intro ?? ""} maxLength={120} onChange={(e) => patch({ intro: e.target.value })} />
			</Field>
			<Field label={t("persona")} hint={t("personaHint")}>
					<div className="space-y-2">
						{PART_KEYS.map(([key, label, hint, rows]) => (
							<div key={key} className="rounded-lg border border-ink-700 bg-ink-900">
								<div className="flex items-baseline gap-2 border-b hairline px-3 py-1.5 text-xs font-semibold text-ink-300">
									{so(label)}
									<span className="ml-auto font-normal text-ink-500">{so(hint)}</span>
								</div>
								<Textarea rows={rows} className="border-0 bg-transparent" value={partsOf(draft)[key] ?? ""} onChange={(e) => patchPart(key, e.target.value)} />
							</div>
						))}
					</div>
				</Field>
			{(modes.length > 0 || draft.modeId) && (
				<Field label={t("agentMode")} hint={t("agentModeHint")}>
					<Select value={draft.modeId ?? ""} onChange={(e) => patch({ modeId: e.target.value || undefined })}>
						<option value="">{t("noMode")}</option>
						{draft.modeId && !modes.some((m) => m.id === draft.modeId) && <option value={draft.modeId}>{draft.modeId}</option>}
						{modes.map((m) => (
							<option key={m.id} value={m.id}>
								{m.title}
							</option>
						))}
					</Select>
				</Field>
			)}
			<Field label={t("runtime")} hint={t("runtimeHint")}>
				<Select value={draft.runtime ?? "pi"} onChange={(e) => patch({ runtime: e.target.value === "pi" ? undefined : (e.target.value as BotRuntime) })}>
					<option value="pi">PI</option>
					<option value="claude-code">Claude Code</option>
					<option value="codex">Codex</option>
				</Select>
			</Field>
			{!draft.trial && (
				<Field label={t("botAccess")} hint={t("botAccessHint")}>
					<Select value={draft.access ?? ""} onChange={(e) => patch({ access: e.target.value ? (e.target.value as GroupAccess) : undefined })}>
						<option value="">{t("botAccessGroup")}</option>
						<option value="readonly">{t("accessReadonly")}</option>
						<option value="edits">{t("accessEdits")}</option>
						<option value="full">{t("accessFull")}</option>
					</Select>
				</Field>
			)}
			<Field label={t("model")}>
				<Select
					value={modelKey}
					onChange={(e) => {
						const [provider = "", id = ""] = e.target.value.split("\u0000");
						patch({ model: provider && id ? { provider, id } : undefined });
					}}
				>
					<option value="">{defaultModel ? `${t("defaultModel")} · ${defaultModel.id}` : t("defaultModel")}</option>
					{models.map((m) => (
						<option key={`${m.provider}/${m.id}`} value={`${m.provider}\u0000${m.id}`}>
							{m.name} · {m.provider}
						</option>
					))}
				</Select>
				{!draft.model && (draft.runtime ?? "pi") === "pi" && <DefaultModelLink surface="groups" />}
			</Field>
			{(draft.runtime ?? "pi") === "pi" && (
				<Field label={t("thinking")} hint={t("thinkingHint")}>
					<Select value={draft.thinking ?? ""} onChange={(e) => patch({ thinking: e.target.value ? (e.target.value as ThinkingLevel) : undefined })}>
						<option value="">{t("defaultThinking")}</option>
						{levels.map((l) => (
							<option key={l} value={l}>
								{l}
							</option>
						))}
					</Select>
				</Field>
			)}
			<div className="flex items-center gap-2 pt-1">
				{bot && (
					<Button variant="danger" onClick={() => void remove()}>
						{t("deleteBot")}
					</Button>
				)}
				<span className="flex-1" />
				<Button variant="outline" disabled={busy || !draft.name?.trim() || !draft.persona?.trim()} onClick={() => void startShare()} title={k("saveFirst")}>
					<Share2 className="size-3.5" />
					{saved?.market?.mine ? k("shareUpdate") : k("shareEntry")}
				</Button>
				<Button onClick={onClose}>{t("cancel")}</Button>
				<Button variant="primary" disabled={busy || !draft.name?.trim()} onClick={() => void save()}>
					{t("save")}
				</Button>
			</div>
		</Dialog>
		{sharing && (
			<ShareDialog
				bot={sharing}
				onClose={() => setSharing(null)}
				onShared={(b) => {
					setSaved(b);
					setDraft((d) => ({ ...d, market: b.market }));
					setStatusKey((n) => n + 1);
				}}
			/>
		)}
		</>
	);
}
