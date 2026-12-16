import { permissionDiff, type PluginPermissions } from "@bambao/protocol";
import { LoaderCircle, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { refreshPlugins, toast } from "../../lib/store.ts";
import { Button, Dialog } from "../ui.tsx";
import { installPlugin } from "./api.ts";
import { PM } from "./messages.ts";
import { PermissionList, PluginIcon } from "./parts.tsx";

export interface InstallTarget {
	name: string;
	displayName: string;
	icon: string | null;
	version: string;
	author?: string | null;
	permissions: PluginPermissions;
	tools?: readonly string[];
	commands?: readonly string[];
	/** What changed in this version (updates only). */
	note?: string;
	/** The installed version's permissions: set for an update, which then only highlights what is new. */
	before?: PluginPermissions;
}

/** Confirms an install or an update: the permissions in plain words, and the warning that nothing enforces them yet. */
export function InstallDialog({ target, onClose, onDone }: { target: InstallTarget; onClose: () => void; onDone: () => void }) {
	const t = useT(PM);
	const [busy, setBusy] = useState(false);
	const added = target.before ? permissionDiff(target.before, target.permissions) : undefined;
	const addedCount = added ? added.capabilities.length + added.hosts.length : 0;

	const go = async () => {
		setBusy(true);
		const r = await installPlugin(target.name, target.version);
		setBusy(false);
		if (!r) return;
		toast(target.before ? t("updatedToast", { name: target.displayName, v: target.version }) : t("installedToast", { name: target.displayName }));
		await refreshPlugins();
		onDone();
		onClose();
	};

	return (
		<Dialog title={target.before ? t("updateTitle", { name: target.displayName, v: target.version }) : t("installTitle", { name: target.displayName })} onClose={onClose}>
			<div className="flex items-center gap-3">
				<PluginIcon icon={target.icon} />
				<div className="min-w-0 text-sm text-ink-500">
					<span className="font-mono">{target.name}</span> · {target.version}
					{target.author && <> · {target.author}</>}
					{target.before && <div className={addedCount ? "text-amber-400" : ""}>{addedCount ? t("addedN", { n: addedCount }) : t("noneAdded")}</div>}
				</div>
			</div>
			<PermissionList permissions={target.permissions} tools={target.tools} commands={target.commands} added={added} />
			{target.note && (
				<p className="rounded-xl border hairline px-3 py-2 text-sm text-ink-300">
					<b className="text-ink-200">{t("whatChanged")}</b>
					{target.note}
				</p>
			)}
			<p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
				<TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> {t("noSandbox")}
			</p>
			<div className="flex justify-end gap-2">
				<Button variant="outline" onClick={onClose} disabled={busy}>
					{target.before ? t("later") : t("cancel")}
				</Button>
				<Button variant="primary" onClick={() => void go()} disabled={busy}>
					{busy && <LoaderCircle className="size-4 animate-spin" />}
					{busy ? t("installing") : target.before ? t("update") : t("install")}
				</Button>
			</div>
		</Dialog>
	);
}
