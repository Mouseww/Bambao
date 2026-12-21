// The model's own task list, read back from the branch so it survives compaction and long gaps.
import { parseTodos, TODO_TOOL, type TodoItem } from "@bambao/protocol";
import type { BranchEntry } from "./branch.ts";

/** The list from the newest successful todo_write result, or undefined when the model never wrote one. */
export function lastTodos(branch: readonly BranchEntry[]): TodoItem[] | undefined {
	for (const entry of branch.toReversed()) {
		const m = entry.message;
		if (entry.type !== "message" || m?.role !== "toolResult" || m.toolName !== TODO_TOOL || m.isError) continue;
		const details = m.details as { todos?: unknown } | undefined;
		if (!details?.todos) continue;
		return parseTodos({ todos: details.todos });
	}
	return undefined;
}

export const unfinished = (todos: readonly TodoItem[]): TodoItem[] => todos.filter((t) => t.status !== "completed");

const MARK = { completed: "[x]", in_progress: "[>]", pending: "[ ]" } as const;

/** Prompt section for an open list; undefined when there is no list or every item is done. */
export function todoSection(todos: readonly TodoItem[] | undefined): string | undefined {
	if (!todos?.length || !unfinished(todos).length) return undefined;
	const lines = todos.map((t, i) => `${i + 1}. ${MARK[t.status]} ${t.content}`);
	return [`Your current task list (from your last ${TODO_TOOL}). Continue from the in-progress item; update the list as items finish.`, ...lines].join("\n");
}
