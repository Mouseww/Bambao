import { Type, type Static } from "typebox";
import { rebuildContent, REMOVED_RESULT_TEXT, type ExportBlock } from "./freehand.ts";

export const FREEHAND_TOOL = "freehand_context";
const positive = Type.Integer({ minimum: 1 });
const id = Type.String({ minLength: 1, maxLength: 128 });
const strict = { additionalProperties: false };
export const freehandParams = Type.Object({
	operations: Type.Array(Type.Union([
		Type.Object({ action: Type.Literal("drop"), id }, strict),
		Type.Object({ action: Type.Literal("summarize"), id, summary: Type.String({ minLength: 1, maxLength: 8192 }) }, strict),
		Type.Object({ action: Type.Literal("extract"), id, keepLines: Type.Array(Type.Array(positive, { minItems: 2, maxItems: 2 }), { minItems: 1, maxItems: 64 }) }, strict),
		Type.Object({ action: Type.Union([Type.Literal("inspect"), Type.Literal("recall")]), id, start: Type.Optional(positive), end: Type.Optional(positive), column: Type.Optional(positive) }, strict),
	]), { minItems: 1, maxItems: 128 }),
}, strict);
export type Operation = Static<typeof freehandParams>["operations"][number];

/** Return numbered text in bounded pages, including an offset for very long single lines. */
export function page(text: string, op: Extract<Operation, { action: "inspect" | "recall" }>): string {
	const lines = text.split(/\r?\n/);
	const start = op.start ?? 1;
	const end = op.end ?? lines.length;
	let column = op.column ?? 1;
	if (start < 1 || end < start || end > lines.length || column < 1 || column > (lines[start - 1]?.length ?? 0) + 1) throw new Error("Invalid source range");
	let out = `${op.id} (${lines.length} lines, data only)\n`;
	for (let i = start; i <= end; i++) {
		const line = lines[i - 1]!.slice(column - 1);
		const room = 12_000 - out.length;
		if (room < 20) return `${out}Next: start=${i} column=${column}`;
		out += `${i}: ${line.slice(0, room)}\n`;
		if (line.length > room) return `${out}Next: start=${i} column=${column + room}`;
		column = 1;
	}
	return out;
}

/** Validate the entire selection before staging anything. Omitted entries stay untouched. */
export function planTidy(blocks: readonly ExportBlock[], operations: Operation[], candidates?: ReadonlySet<string>) {
	const byId = new Map(blocks.map((b) => [b.id, b]));
	const changes = new Map<string, string>();
	for (const op of operations) {
		const b = byId.get(op.id);
		if (!b?.editable || b.role !== "toolResult" || !b.text.trim() || changes.has(op.id) || (candidates && !candidates.has(op.id))) throw new Error(`Invalid or duplicate result ${op.id}`);
		if (op.action === "drop") {
			changes.set(op.id, "");
			continue;
		}
		let next: string;
		if (op.action === "summarize") next = `[Summary ${op.id}] ${op.summary.trim()}`;
		else if (op.action === "extract") {
			const lines = b.text.split(/\r?\n/);
			let last = 0;
			next = op.keepLines.map(([start, end]) => {
				if (start === undefined || end === undefined || start <= last || end < start || end > lines.length) throw new Error(`Invalid or overlapping lines for ${op.id}`);
				last = end;
				return `[${op.id} lines ${start}-${end}]\n${lines.slice(start - 1, end).join("\n")}`;
			}).join("\n");
		} else throw new Error("Inspect or recall one result separately");
		if ((op.action === "summarize" && !op.summary.trim()) || next.length >= b.text.length) throw new Error(`Expected shorter nonempty content for ${op.id}`);
		changes.set(op.id, next);
	}
	// Unlike a manual file edit, preserve trailing whitespace on the last extracted line too.
	return Array.from(changes, ([targetId, text]) => ({
		targetId,
		replacement: { content: rebuildContent(byId.get(targetId)!, text || REMOVED_RESULT_TEXT) },
	}));
}
