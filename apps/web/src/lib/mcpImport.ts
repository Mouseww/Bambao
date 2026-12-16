// Selection and result rules of the MCP import dialog (screen 08), kept apart from the component so they test alone.
import type { McpImportCandidate } from "@bambao/protocol";

export const candidateKey = (c: Pick<McpImportCandidate, "source" | "sourcePath" | "name">): string => `${c.source}\n${c.sourcePath}\n${c.name}`;

/**
 * Everything not already in Bambao starts checked; a name found in several sources only at its first one, since the
 * import keeps one server per name and skips the rest.
 */
export function initialSelection(list: readonly McpImportCandidate[]): Set<string> {
	const fresh = list.filter((c) => !c.exists);
	const firsts = fresh.filter((c, i) => fresh.findIndex((o) => o.name === c.name) === i);
	return new Set(firsts.map(candidateKey));
}

/** Toast after an import: how many came in and, when some did not, how many were skipped. */
export function importedToast(res: { imported: readonly string[]; skipped: readonly string[] }): { key: "imported" | "importedSkipped"; n: number; m: number } {
	return { key: res.skipped.length ? "importedSkipped" : "imported", n: res.imported.length, m: res.skipped.length };
}
