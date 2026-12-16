import type { ParityFeature } from "@bambao/protocol";
import { defineMessages, useT } from "../lib/i18n.ts";
import { onlyBadge } from "../lib/parity.ts";
import { usePrefs } from "../lib/prefs.ts";
import { Badge } from "./ui.tsx";

const M = defineMessages({
	zh: { partial: "部分支持", estimate: "估算" },
	en: { partial: "Partial support", estimate: "Estimate" },
});

/** "部分支持": the setting works on every agent, some of them with limits the tooltip names. */
export function PartialBadge({ title }: { title?: string }) {
	const t = useT(M);
	return (
		<Badge tone="muted" title={title}>
			{t("partial")}
		</Badge>
	);
}

/** "估算": figures counted locally rather than reported by the agent. */
export function EstimateBadge({ title }: { title?: string }) {
	const t = useT(M);
	return (
		<Badge tone="muted" title={title}>
			{t("estimate")}
		</Badge>
	);
}

/** "仅 PI": only the agents RUNTIME_PARITY lists for the feature have it. */
export function OnlyBadge({ feature, title }: { feature: ParityFeature; title?: string }) {
	const lang = usePrefs((s) => s.lang);
	return (
		<Badge tone="sky" title={title}>
			{onlyBadge(feature, lang)}
		</Badge>
	);
}
