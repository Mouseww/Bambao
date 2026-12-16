// Labels that say which agents support a feature. The runtime lists come from RUNTIME_PARITY, so the text follows
// the table instead of being written out by hand in every component.
import { type ParityFeature, type ParitySupport, paritySupport, RUNTIME_LABEL, type RuntimeKind, supportedRuntimes } from "@bambao/protocol";
import type { Lang } from "./prefs.ts";

const ORDER: readonly RuntimeKind[] = ["pi", "claude-code", "codex", "opencode", "acp"];

/** "PI、Claude Code" in Chinese, "PI and Claude Code" / "PI, Codex and ACP" in English. */
export function joinRuntimes(kinds: readonly RuntimeKind[], lang: Lang): string {
	const names = kinds.map((k) => RUNTIME_LABEL[k]);
	if (lang === "zh" || names.length < 2) return names.join("、");
	return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Runtimes whose support for `feature` is exactly `level`, in display order. */
export function runtimesAt(feature: ParityFeature, level: ParitySupport, except: readonly RuntimeKind[] = []): RuntimeKind[] {
	return ORDER.filter((k) => !except.includes(k) && paritySupport(k, feature) === level);
}

/** Badge text such as "仅 PI" / "PI only". */
export function onlyBadge(feature: ParityFeature, lang: Lang): string {
	const list = joinRuntimes(supportedRuntimes(feature), lang);
	return lang === "zh" ? `仅 ${list}` : `${list} only`;
}

/** Tooltip text such as "仅 PI、Claude Code 支持" / "Only PI and Claude Code support this". */
export function onlySupported(feature: ParityFeature, lang: Lang): string {
	const kinds = supportedRuntimes(feature);
	const list = joinRuntimes(kinds, lang);
	if (lang === "zh") return `仅 ${list} 支持`;
	return `Only ${list} ${kinds.length > 1 ? "support" : "supports"} this`;
}

/** Context makeup counted by the runtime itself; anything less is shown as an estimate. */
export function contextIsEstimate(runtime: RuntimeKind, estimated: boolean | undefined): boolean {
	return Boolean(estimated) || paritySupport(runtime, "contextBreakdownExact") !== "full";
}

/** The chat's agent by name, or a neutral "这个 Agent" / "this agent" while its name is not known. */
export function agentLabel(name: string | undefined, lang: Lang): string {
	const known = name?.trim();
	if (known) return known;
	return lang === "zh" ? "这个 Agent" : "this agent";
}

/**
 * Why compaction is unavailable. An ACP agent offers it only after it reports context usage, and a resumed chat has
 * no report until its next reply: the client cannot tell "not yet" from "never", so ACP gets a text that covers both.
 */
export function noCompactReason(runtime: RuntimeKind | undefined): "noCompact" | "noCompactUntilUsage" {
	return runtime === "acp" ? "noCompactUntilUsage" : "noCompact";
}

/** PI applies a changed setting at once; the other agents pick it up when their next turn starts. */
export function appliesNextTurn(runtime: RuntimeKind | undefined): boolean {
	return (runtime ?? "pi") !== "pi";
}
