// Small pieces other screens use to say which model "no choice" ends up with, kept apart from the Settings page so
// the composer and editors can import them without pulling in the whole settings view.
import type { DefaultModelSurface, ModelRef } from "@bambao/protocol";
import { defineMessages, useT } from "../lib/i18n.ts";
import { openSettings, useStore } from "../lib/store.ts";

const M = defineMessages({
	zh: { noteUses: "不单独选择时使用", noteChange: "在设置里修改", noteNone: "默认模型", defaultTag: "默认" },
	en: { noteUses: "Without its own choice it uses", noteChange: "change it in Settings", noteNone: "the default model", defaultTag: "Default" },
});

/** The model Settings gives a place: its own, else the global default. */
export function useDefaultModel(surface: DefaultModelSurface): ModelRef | undefined {
	return useStore((s) => s.hostSettings?.defaultModels?.[surface] ?? s.hostSettings?.defaultModels?.global);
}

/** One line under a model choice: what "no choice" means today, with a way to change it. */
export function DefaultModelLink({ surface }: { surface: Exclude<DefaultModelSurface, "global"> }) {
	const t = useT(M);
	const model = useDefaultModel(surface);
	return (
		<p className="mt-1.5 text-xs text-ink-500">
			{t("noteUses")} <span className="font-mono text-ink-400">{model ? model.id : t("noteNone")}</span> ·{" "}
			<button type="button" className="text-sky-400 hover:underline" onClick={() => openSettings("defaultModels")}>
				{t("noteChange")}
			</button>
		</p>
	);
}

/** Small "default" marker for a model chip whose model is the one Settings picks for new chats. */
export function DefaultModelTag({ model }: { model: ModelRef | null | undefined }) {
	const t = useT(M);
	const preset = useDefaultModel("newChat");
	if (!model || !preset || model.provider !== preset.provider || model.id !== preset.id) return null;
	return <span className="shrink-0 rounded bg-ember-500/15 px-1.5 text-[11px] text-ember-300">{t("defaultTag")}</span>;
}
