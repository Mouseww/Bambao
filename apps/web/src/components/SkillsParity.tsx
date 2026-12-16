import { Info } from "lucide-react";
import { defineMessages, useT } from "../lib/i18n.ts";
import { joinRuntimes, runtimesAt } from "../lib/parity.ts";
import { usePrefs } from "../lib/prefs.ts";

const M = defineMessages({
	zh: { parity: "Skills 装一次，{native} 都能直接用。{prompt} 通过提示词使用。" },
	en: { parity: "Install a skill once and {native} can all use it directly. {prompt} uses it through the prompt." },
});

/** Skills page notice: which agents load skills natively and which get them through the prompt. */
export function SkillsParity() {
	const t = useT(M);
	const lang = usePrefs((s) => s.lang);
	const native = joinRuntimes(runtimesAt("skillsNative", "full"), lang);
	const prompt = joinRuntimes(runtimesAt("skillsNative", "none"), lang);
	return (
		<div className="inline-flex items-center gap-1.5 rounded-md bg-sky-400/12 px-2.5 py-1 text-xs text-sky-400">
			<Info className="size-3.5 shrink-0" />
			{t("parity", { native, prompt })}
		</div>
	);
}
