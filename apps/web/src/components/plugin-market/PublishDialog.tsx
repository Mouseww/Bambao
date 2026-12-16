import { blocking, isVersion, PLUGIN_CATEGORIES, PLUGIN_LIMITS, type PluginCategory, type PluginFinding } from "@bambao/protocol";
import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { toast } from "../../lib/store.ts";
import { Button, Dialog, Input, Select, Textarea } from "../ui.tsx";
import { localDraft, publishPlugin, type LocalPluginDraft } from "./api.ts";
import { PM } from "./messages.ts";
import { CapabilityChips, Findings, PluginIcon } from "./parts.tsx";

/** Earlier answers for this plugin, so a new version starts from what was published last time. */
export interface PublishDefaults {
	displayName?: string;
	description?: string;
	category?: PluginCategory;
	icon?: string;
	/** The last published version: the field starts one patch above it. */
	after?: string;
}

const bump = (v: string) => {
	const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v);
	return m ? `${m[1]}.${m[2]}.${Number(m[3]) + 1}` : "1.0.0";
};

/** Publishes a local folder plugin. Permissions come from the analysis; blocking findings keep the button off. */
export function PublishDialog({ name, defaults, onClose, onDone }: { name: string; defaults?: PublishDefaults; onClose: () => void; onDone?: () => void }) {
	const t = useT(PM);
	const [draft, setDraft] = useState<LocalPluginDraft | null>(null);
	const [displayName, setDisplayName] = useState(defaults?.displayName ?? name);
	const [description, setDescription] = useState(defaults?.description ?? "");
	const [category, setCategory] = useState<PluginCategory>(defaults?.category ?? "tools");
	const [icon, setIcon] = useState(defaults?.icon ?? "");
	const [version, setVersion] = useState(defaults?.after ? bump(defaults.after) : "1.0.0");
	const [note, setNote] = useState("");
	const [consent, setConsent] = useState(false);
	const [busy, setBusy] = useState(false);
	const [refusal, setRefusal] = useState<{ text?: string; findings?: PluginFinding[] } | null>(null);

	// The parent passes a fresh onClose each render; reading it through a ref keeps the draft from being fetched again.
	const close = useRef(onClose);
	close.current = onClose;
	useEffect(() => {
		void localDraft(name).then((d) => {
			if (!d) return close.current();
			setDraft(d);
			if (!defaults?.after && d.version && isVersion(d.version) && d.version !== "0.1.0") setVersion(d.version);
		});
	}, [name, defaults?.after]);

	const blocks = draft ? blocking(draft.analysis) : [];
	const ready = !!draft && !blocks.length && consent && displayName.trim().length > 0 && isVersion(version.trim()) && !busy;

	const submit = async () => {
		setBusy(true);
		setRefusal(null);
		const r = await publishPlugin({ name, version: version.trim(), displayName, description, category, ...(icon.trim() ? { icon: icon.trim() } : {}), note });
		setBusy(false);
		if (r.ok) {
			toast(t("submitted", { name: displayName.trim(), v: r.data.version }));
			onDone?.();
			onClose();
			return;
		}
		// The sign-in dialog opens underneath this one: step aside so it can be used. The answers are lost; publishing again is quick.
		if (r.code === "login") return onClose();
		const data = (r.data ?? {}) as { reason?: string; after?: string; findings?: PluginFinding[]; problems?: string[] };
		if (data.reason === "version") setRefusal({ text: t("versionAfter", { v: data.after ?? "" }) });
		else if (data.reason === "analysis" && data.findings) setRefusal({ findings: data.findings });
		else if (data.reason === "bundle") setRefusal({ text: t("badBundle", { msg: data.problems?.[0] ?? "" }) });
		else if (r.code === "name_unavailable") setRefusal({ text: t("nameTaken") });
		else setRefusal({ text: r.message ?? t("refused", { code: r.code }) });
	};

	return (
		<Dialog title={t("publishTitle", { name })} onClose={onClose}>
			<p className="text-sm text-ink-500">{t("publishHint")}</p>
			{!draft ? (
				<div className="grid place-items-center py-8 text-ink-500">
					<LoaderCircle className="size-5 animate-spin" />
				</div>
			) : (
				<>
					<div className="grid gap-3 sm:grid-cols-[1fr_7rem_8rem]">
						<label className="space-y-1">
							<span className="text-xs font-semibold text-ink-300">{t("displayName")}</span>
							<Input className="w-full" maxLength={PLUGIN_LIMITS.displayName} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
						</label>
						<label className="space-y-1">
							<span className="text-xs font-semibold text-ink-300">{t("version")}</span>
							<Input className="w-full font-mono" value={version} onChange={(e) => setVersion(e.target.value)} />
						</label>
						<label className="space-y-1">
							<span className="text-xs font-semibold text-ink-300">{t("category")}</span>
							<Select className="w-full" value={category} onChange={(e) => setCategory(e.target.value as PluginCategory)}>
								{PLUGIN_CATEGORIES.map((c) => (
									<option key={c} value={c}>
										{t(`cat_${c}`)}
									</option>
								))}
							</Select>
						</label>
					</div>
					<label className="block space-y-1">
						<span className="text-xs font-semibold text-ink-300">{t("description")}</span>
						<Textarea rows={2} className="w-full" maxLength={PLUGIN_LIMITS.description} value={description} onChange={(e) => setDescription(e.target.value)} />
					</label>
					<div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
						<label className="space-y-1">
							<span className="text-xs font-semibold text-ink-300">{t("note")}</span>
							<Input className="w-full" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
						</label>
						<label className="space-y-1">
							<span className="text-xs font-semibold text-ink-300">{t("icon")}</span>
							<div className="flex items-center gap-2">
								<PluginIcon icon={icon.trim() || null} />
								<Input className="w-full" maxLength={16} value={icon} onChange={(e) => setIcon(e.target.value)} />
							</div>
						</label>
					</div>
					<div className="space-y-1.5">
						<span className="text-xs font-semibold text-ink-300">{t("permissionsAuto")}</span>
						{draft.permissions.capabilities.length ? <CapabilityChips caps={draft.permissions.capabilities} hosts={draft.permissions.hosts} /> : <p className="text-xs text-ink-500">{t("noPermissions")}</p>}
					</div>
					{blocks.length > 0 ? (
						<div className="space-y-1.5">
							<span className="text-xs font-semibold text-rose-400">{t("blocked")}</span>
							<Findings findings={blocks} clean={false} />
						</div>
					) : (
						<Findings findings={draft.analysis.findings} clean={false} />
					)}
					{refusal && (refusal.findings ? <Findings findings={refusal.findings} clean={false} /> : <p className="rounded-xl bg-rose-500/10 px-3 py-2 text-sm text-rose-400">{refusal.text}</p>)}
					<label className="flex items-start gap-2 text-sm text-ink-300">
						<input type="checkbox" className="mt-1" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
						{t("consent")}
					</label>
					<div className="flex justify-end gap-2">
						<Button variant="outline" onClick={onClose}>
							{t("cancel")}
						</Button>
						<Button variant="primary" disabled={!ready} onClick={() => void submit()}>
							{busy && <LoaderCircle className="size-4 animate-spin" />}
							{busy ? t("submitting") : t("submit")}
						</Button>
					</div>
				</>
			)}
		</Dialog>
	);
}
