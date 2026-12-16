import type { ContextMode } from "@bambao/protocol";
import { defineMessages, useT } from "../lib/i18n.ts";
import { agentLabel, onlySupported } from "../lib/parity.ts";
import { usePrefs } from "../lib/prefs.ts";
import { AUTO_ONLY, draftContextModes, setContextMode, useStore } from "../lib/store.ts";
import { OnlyBadge } from "./ParityBadge.tsx";
import { Segmented } from "./SettingsView.tsx";

const M = defineMessages({
	zh: {
		label: "上下文模式",
		auto: "自动压缩",
		freehand: "FreeHand",
		hint: "让模型自己整理上下文。适合能力强的模型。",
		unsupported: "{only}，当前对话用的是 {agent}",
	},
	en: {
		label: "Context mode",
		auto: "Auto-compact",
		freehand: "FreeHand",
		hint: "Let the model tidy its own context. Suits strong models.",
		unsupported: "{only}; this chat uses {agent}",
	},
});

/** The modes the chat (or the new chat about to start) can use, and the one in effect. */
function useContextMode(): { modes: readonly ContextMode[]; value: ContextMode } {
	const modes = useStore((s) => (s.session ? (s.session.capabilities.contextModes ?? AUTO_ONLY) : draftContextModes(s)));
	const chosen = useStore((s) => (s.session ? s.session.contextMode : (s.draftContextMode ?? "auto")));
	// Never claim a mode the agent does not have (a draft FreeHand left over from another agent).
	return { modes, value: modes.includes(chosen) ? chosen : "auto" };
}

/** Run settings row: automatic compaction or FreeHand (the model curates its own context; PI only). */
export function ContextModeRow({ agentName }: { agentName?: string }) {
	const t = useT(M);
	const lang = usePrefs((s) => s.lang);
	const { modes, value } = useContextMode();
	const freehand = modes.includes("freehand");
	return (
		<div className="px-3.5 py-1.5">
			<div className="flex min-h-9 items-center gap-3">
				<span className="flex shrink-0 items-center gap-1.5 text-xs text-ink-500">
					{t("label")}
					<OnlyBadge feature="contextMode" />
				</span>
				<div className="flex min-w-0 flex-1 items-center justify-end">
					<Segmented<ContextMode>
						value={value}
						onChange={(mode) => void setContextMode(mode)}
						options={[
							{ value: "auto", label: t("auto") },
							{
								value: "freehand",
								label: t("freehand"),
								disabled: !freehand,
								title: freehand ? undefined : t("unsupported", { only: onlySupported("contextMode", lang), agent: agentLabel(agentName, lang) }),
							},
						]}
					/>
				</div>
			</div>
			<div className="text-xs text-ink-500">{t("hint")}</div>
		</div>
	);
}
