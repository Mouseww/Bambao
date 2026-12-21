// In a coding chat the tools of non-coding plugins are deferred: still reachable through PI's tool_search,
// but not declared to the model up front. Fewer declared tools means fewer wrong picks and less drift.
import { stat } from "node:fs/promises";
import { join } from "node:path";

/** Plugin name -> one line for the namespace listing tool_search ranks against. */
export const DEFERRED_PLUGINS: Readonly<Record<string, string>> = {
	studio: "Novel, comic and short-video creation studio: outlines, chapters, storyboards, rendering, publishing",
	media: "Image and video generation",
	browser: "Built-in web browser: open pages, click, fill forms, screenshots, fetch URLs",
	"computer-use": "Operate desktop applications: windows, clicks, typing, clipboard",
	pet: "Desktop pet and device care: notifications, processes, power, cleanup, screenshots",
	ssh: "Configured SSH servers: run commands, upload and download files",
	flows: "Saved multi-step agent flows: create, list, run",
	automations: "Scheduled automations: create, list, delete",
	connectors: "Third-party services the user connected (GitHub, Jira, Outlook, databases)",
	assistant: "Personal assistant: delegate tasks to project folders, daily briefing",
	groups: "Group chat tasks and members",
};

export const TOOL_SEARCH = "tool_search";

export type ToolScene = "coding" | "full";

interface DeferrableTool {
	name?: unknown;
	exposure?: unknown;
	namespace?: unknown;
}

/** The definition as a deferred tool in its plugin's namespace; untouched for plugins that stay declared. */
export function deferDefinition<T extends DeferrableTool>(def: T, plugin: string): T {
	const description = DEFERRED_PLUGINS[plugin];
	if (!description || def.exposure !== undefined) return def;
	return { ...def, exposure: "deferred", namespace: { name: plugin, description } };
}

const PROJECT_MARKERS = [".git", "package.json", "Cargo.toml", "go.mod", "pyproject.toml", "pom.xml", "build.gradle", "build.gradle.kts", "CMakeLists.txt"];

const has = async (path: string): Promise<boolean> => {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
};

/** A code project: some build or VCS marker, and not a creation-studio folder (those keep `works/`). */
export async function isCodingProject(dir: string): Promise<boolean> {
	if (await has(join(dir, "works"))) return false;
	for (const marker of PROJECT_MARKERS) if (await has(join(dir, marker))) return true;
	return false;
}
