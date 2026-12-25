import { Pi } from "lucide-react";
import type { RuntimeKind } from "@bambao/protocol";
import { Mark } from "./RuntimeMenu.tsx";

const NAMES: Record<RuntimeKind, string> = { pi: "PI", "claude-code": "Claude Code", codex: "Codex", opencode: "opencode", acp: "ACP" };

/** Which agent runtime did a piece of work: its mark and, unless `iconOnly`, its name. */
export function RuntimeTag({ kind, iconOnly }: { kind: RuntimeKind | undefined; iconOnly?: boolean }) {
	if (!kind) return null;
	return (
		<span className="inline-flex shrink-0 items-center gap-1 text-xs text-ink-400" title={NAMES[kind]} aria-label={NAMES[kind]}>
			{kind === "pi" ? <Pi aria-hidden className="size-3.5" /> : <Mark kind={kind} small />}
			{!iconOnly && NAMES[kind]}
		</span>
	);
}
