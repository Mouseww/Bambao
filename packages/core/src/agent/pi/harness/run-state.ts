// What one agent run (one user turn, until it settles) has done, as far as the harness cares.
import { isCheckCommand } from "./check-command.ts";

/** Direct lookups after which the main agent is reminded once that a scout keeps its context clean. */
export const LOOKUP_NUDGE_AT = 8;
const LOOKUP_TOOLS = new Set(["read", "grep", "find", "ls"]);
const MAX_LISTED = 5;

export const LOOKUP_NUDGE = `(You have done ${LOOKUP_NUDGE_AT} direct lookups this run. For further exploration, a scout brief keeps this context clean.)`;

export class RunState {
	/** Files changed by edit/write, in first-change order. */
	readonly changed: string[] = [];
	private step = 0;
	private lastChange = -1;
	private lastCheck = -1;
	lookups = 0;
	delegated = 0;
	editFails = 0;
	lookupNudged = false;
	gated = false;

	/** Counts one finished tool call. Returns true when this call should carry the scout reminder. */
	toolDone(toolName: string, input: Record<string, unknown>, isError: boolean, subagentTool: string): boolean {
		this.step++;
		const path = typeof input.path === "string" ? input.path : "";
		if (toolName === "edit" || toolName === "write") {
			if (isError) this.editFails++;
			else {
				this.lastChange = this.step;
				if (path && !this.changed.includes(path)) this.changed.push(path);
			}
		} else if ((toolName === "bash" || toolName === "powershell") && !isError && isCheckCommand(String(input.command ?? ""))) {
			this.lastCheck = this.step;
		} else if (toolName === subagentTool) {
			this.delegated++;
		} else if (LOOKUP_TOOLS.has(toolName)) {
			this.lookups++;
			if (this.lookups === LOOKUP_NUDGE_AT && !this.delegated && !this.lookupNudged) {
				this.lookupNudged = true;
				return true;
			}
		}
		return false;
	}

	/** Files were changed and no check ran after the last change. */
	get unchecked(): boolean {
		return this.lastChange >= 0 && this.lastCheck < this.lastChange;
	}
}

export interface GateInput {
	unchecked: boolean;
	changed: readonly string[];
	command: string | undefined;
	/** Where to run the command, when it is not the working folder. */
	commandDir?: string;
	openTodos: readonly string[];
}

/** The reminder sent before the run may settle, or undefined when nothing is missing. */
export function gateMessage(input: GateInput): string | undefined {
	const lines: string[] = [];
	if (input.unchecked && input.changed.length) {
		const listed = input.changed.slice(0, MAX_LISTED).join(", ") + (input.changed.length > MAX_LISTED ? ` and ${input.changed.length - MAX_LISTED} more` : "");
		const check = input.command ? `Run \`${input.command}\`${input.commandDir ? ` in ${input.commandDir}` : ""}` : "Run the project's narrowest check for this change";
		lines.push(`- You changed files (${listed}) and have not run a check since. ${check}, or say plainly that the change is not verified and why.`);
	}
	if (input.openTodos.length) {
		lines.push(`- Your task list still has unfinished items: ${input.openTodos.join("; ")}. Finish them, or say which you are leaving and why.`);
	}
	return lines.length ? ["Before you finish:", ...lines].join("\n") : undefined;
}
