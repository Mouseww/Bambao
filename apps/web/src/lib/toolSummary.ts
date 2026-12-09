/** The kinds a run of tool calls is summed up by in the one-line summary above it. */
export type ToolKind = "search" | "read" | "edit" | "run" | "fetch" | "other";

/** Display order of the kinds: looking around first, then changing things, then running. */
const ORDER: readonly ToolKind[] = ["search", "read", "edit", "run", "fetch", "other"];
/** A long run stays one short line: at most this many kinds are named, the rest are summed. */
const MAX_PARTS = 3;

export interface ToolSummary {
	parts: { kind: ToolKind; n: number }[];
	/** Calls of the kinds that did not make the cut. */
	rest: number;
}

export function toolKind(name: string): ToolKind {
	const n = name.toLowerCase();
	if (n === "read") return "read";
	if (n === "write" || n === "edit" || n === "multiedit") return "edit";
	if (n === "grep" || n === "search" || n === "find" || n === "glob" || n === "ls" || n === "web_search") return "search";
	if (n === "bash" || n === "shell") return "run";
	if (n === "webfetch" || n === "web_fetch" || n === "fetch") return "fetch";
	return "other";
}

/** Counts per kind, never names: dozens of steps still read as one short line. */
export function summarizeTools(names: readonly string[]): ToolSummary {
	const counts = new Map<ToolKind, number>();
	for (const name of names) {
		const kind = toolKind(name);
		counts.set(kind, (counts.get(kind) ?? 0) + 1);
	}
	const present = ORDER.filter((k) => counts.has(k)).map((kind) => ({ kind, n: counts.get(kind) as number }));
	if (present.length <= MAX_PARTS) return { parts: present, rest: 0 };
	// Biggest kinds win the slots (ties keep display order); what is left over is only counted.
	const keep = new Set([...present].sort((a, b) => b.n - a.n).slice(0, MAX_PARTS).map((p) => p.kind));
	return { parts: present.filter((p) => keep.has(p.kind)), rest: present.filter((p) => !keep.has(p.kind)).reduce((a, p) => a + p.n, 0) };
}
