// Web access (ChatGPT / Gemini web as the brain): the file and shell tools an agent normally brings along are
// not on the tool bus, so this module wraps the PI SDK's own tools as bus tools. Calls are approved
// automatically; the one fence is that writes and edits must stay inside the workspace.
import { isAbsolute, relative, resolve } from "node:path";
import type { PluginTool, PluginToolResult } from "@bambao/plugin-sdk";
import { AppError } from "@bambao/protocol";
import { isPiMissing } from "../../pi-paths.ts";
import type { BeforeCall, BusSession, ToolBus } from "./tool-bus.ts";

type PiModule = typeof import("@earendil-works/pi-coding-agent");

/**
 * The PI SDK is an optional package that may not be installed when the server starts, so it is loaded here, when web access
 * is turned on, and never through a static import (the desktop bundle checks that nothing reachable from the entry has one).
 */
async function loadPi(): Promise<PiModule> {
	try {
		return await import("@earendil-works/pi-coding-agent");
	} catch (err) {
		if (isPiMissing(err)) throw new AppError("piNotInstalled");
		throw err;
	}
}

/** Fixed id of the web session, so its endpoint is `/mcp/web-access`. */
export const WEB_ACCESS_ID = "web-access";

const READ_ONLY: ReadonlySet<string> = new Set(["read", "grep", "find", "ls"]);
/** Tools whose `path` argument must stay inside the workspace. */
const WRITERS: ReadonlySet<string> = new Set(["write", "edit"]);

/** What the PI SDK's tool factories return; the SDK does not export the type from its entry point. */
type PiTool = ReturnType<PiModule["createReadTool"]>;

function adapt(tool: PiTool): PluginTool {
	return {
		name: tool.name,
		label: tool.label,
		description: tool.description,
		// TypeBox schemas are plain JSON Schema.
		parameters: tool.parameters as unknown as Record<string, unknown>,
		annotations: { readOnlyHint: READ_ONLY.has(tool.name) },
		execute: async (toolCallId, params, signal, onUpdate) => {
			const result = await tool.execute(toolCallId, params, signal, onUpdate as never);
			return result as unknown as PluginToolResult;
		},
	};
}

/** The tools a web model gets for one workspace. */
export async function webAccessTools(cwd: string, platform: NodeJS.Platform = process.platform): Promise<PluginTool[]> {
	const pi = await loadPi();
	// PowerShell on Windows, bash elsewhere.
	const shell = platform === "win32" ? pi.createPowerShellTool(cwd) : pi.createBashTool(cwd);
	const tools = [pi.createReadTool(cwd), pi.createLsTool(cwd), pi.createFindTool(cwd), pi.createGrepTool(cwd), pi.createEditTool(cwd), pi.createWriteTool(cwd), shell];
	return tools.map((t) => adapt(t as unknown as PiTool));
}

/** Whether `target` (absolute or relative to cwd) lies inside `cwd`. */
export function insideWorkspace(cwd: string, target: string): boolean {
	const rel = relative(resolve(cwd), resolve(cwd, target));
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Auto-approve everything except writes that would leave the workspace. */
export function webAccessGuard(cwd: string): BeforeCall {
	return ({ name, args }) => {
		if (!WRITERS.has(name)) return { allow: true };
		const path = typeof args === "object" && args !== null ? (args as { path?: unknown }).path : undefined;
		if (typeof path !== "string" || path === "") return { allow: false, reason: "缺少 path 参数" };
		if (!insideWorkspace(cwd, path)) return { allow: false, reason: `网页接入只允许修改工作区内的文件：${path}` };
		return { allow: true };
	};
}

/** Open the web session on the bus. Replaces a previous one, which revokes its token. */
export async function openWebAccess(bus: ToolBus, cwd: string, onEvent?: Parameters<ToolBus["open"]>[0]["onEvent"], sessionId: string = WEB_ACCESS_ID, guard?: BeforeCall): Promise<BusSession> {
	const tools = await webAccessTools(cwd);
	return bus.open({
		sessionId,
		cwd: () => cwd,
		// Nobody is at the keyboard for a web call, so a tool that asks the user a question gets no answer.
		ui: {} as never,
		hasUI: () => false,
		tools: () => tools,
		// A lent folder is decided by its chat's own permission gate; still, a write never leaves the folder.
		beforeCall: guard ? async (call) => { const fence = await webAccessGuard(cwd)(call); return fence.allow ? guard(call) : fence; } : webAccessGuard(cwd),
		onEvent,
	});
}
