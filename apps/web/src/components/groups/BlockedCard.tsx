import { Lock } from "lucide-react";
import { useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { Button } from "../ui.tsx";
import { type Bot, botById, type GroupAccess, type GroupMessage } from "./api.ts";
import { BotTile } from "./BotTile.tsx";
import { C } from "./copy.ts";
import { P } from "./copy-polish.ts";
import { M } from "./messages.ts";

const RANK: Record<GroupAccess, number> = { readonly: 0, edits: 1, full: 2 };

interface BlockedCardProps {
	notice: NonNullable<GroupMessage["blocked"]>;
	bots: Bot[];
	/** The group's access level right now. */
	access: GroupAccess;
	/** Raise the group's access (when needed) and ask again. */
	onRetry: (access: GroupAccess) => Promise<void>;
	/** Jump to the access part of the settings tab. */
	onOpenAccess: () => void;
}

/** A member's actions were refused by the group's access: say which, and offer the one change that would let them run. */
export function BlockedCard({ notice, bots, access, onRetry, onOpenAccess }: BlockedCardProps) {
	const t = useT(M);
	const c = useT(C);
	const p = useT(P);
	const [busy, setBusy] = useState(false);
	const bot = botById(bots, notice.botId);
	const level = notice.need === "full" ? t("accessFull") : t("accessEdits");
	const enough = RANK[access] >= RANK[notice.need];
	// Raising the group does not help a member that is limited by its own setting.
	const ownLimit = bot?.access !== undefined && RANK[bot.access] < RANK[notice.need];
	const retry = async () => {
		setBusy(true);
		await onRetry(enough ? access : notice.need);
		setBusy(false);
	};
	return (
		<div className="my-3 flex max-w-xl items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/5 px-4 py-3">
			{bot ? <BotTile bot={bot} size="md" badge={false} /> : <Lock className="mt-0.5 size-4 text-amber-500" />}
			<div className="min-w-0 flex-1">
				<div className="text-sm text-ink-100">{p("blockedTitle", { name: bot?.name ?? t("removedBot") })}</div>
				<div className="mt-0.5 truncate text-xs text-ink-500">{p("blockedTools", { tools: notice.tools.join("、") })}</div>
				{ownLimit && <div className="mt-0.5 text-xs text-ink-500">{t("botAccessLow", { level })}</div>}
				{enough && !ownLimit && <div className="mt-0.5 text-xs text-ink-500">{p("blockedDone", { level: access === "full" ? t("accessFull") : t("accessEdits") })}</div>}
				<div className="mt-2.5 flex flex-wrap gap-2">
					{!ownLimit && (
						<Button variant="primary" disabled={busy} onClick={() => void retry()}>
							{enough ? c("retryAction") : p("blockedRaise", { level })}
						</Button>
					)}
					<Button variant="outline" onClick={onOpenAccess}>
						{p("blockedSettings")}
					</Button>
				</div>
			</div>
		</div>
	);
}
