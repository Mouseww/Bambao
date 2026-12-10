import { isAbsolute, relative, resolve } from "node:path";
import type { ModelRef } from "@bambao/protocol";
import type { PluginContext } from "@bambao/plugin-sdk";
import type { JobQueue } from "./jobs.ts";
import { type WorkMeta, getWork, workDir } from "./works.ts";

export interface StudioRuntime {
	ctx: PluginContext;
	jobs: JobQueue;
}

export type Rpc = (method: string, handler: (params: Record<string, unknown>) => unknown) => void;

const norm = (p: string) => resolve(p).replace(/[\\/]+$/, "").toLowerCase();

export const str = (v: unknown, what: string): string => {
	if (typeof v !== "string" || !v.trim()) throw new Error(`缺少参数：${what}`);
	return v;
};

/** A workspace path from a client counts only if the user added it to the app. */
export async function workspaceOf(ctx: PluginContext, params: Record<string, unknown>): Promise<string> {
	const wanted = norm(str(params.workspace, "workspace"));
	const found = (await ctx.workspaces()).find((w) => norm(w.path) === wanted);
	if (!found) throw new Error("工作区不存在，请先在侧栏添加");
	return found.path;
}

/** The workspace that contains a folder (a tool's cwd), if any. */
export async function workspaceContaining(ctx: PluginContext, cwd: string): Promise<string> {
	const hit = (await ctx.workspaces()).find((w) => {
		const rel = relative(resolve(w.path), resolve(cwd));
		return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
	});
	if (!hit) throw new Error("当前目录不在已添加的工作区里");
	return hit.path;
}

export interface WorkRef {
	workspace: string;
	work: WorkMeta;
	dir: string;
}

export async function workOf(ctx: PluginContext, params: Record<string, unknown>): Promise<WorkRef> {
	const workspace = await workspaceOf(ctx, params);
	const work = await getWork(workspace, str(params.work, "work"));
	return { workspace, work, dir: workDir(workspace, work.name) };
}

/**
 * The model for writing calls: the one chosen for the book, else the first model of the first enabled gateway.
 * With neither, nothing is passed and the host uses the Bambao platform model.
 */
export function pickModel(ctx: PluginContext, chosen?: ModelRef): ModelRef | undefined {
	if (chosen) return chosen;
	for (const g of ctx.gateways()) {
		if (g.enabled === false) continue;
		const m = g.models[0];
		if (m) return { provider: g.id, id: m.id };
	}
	return undefined;
}

const CALL_TIMEOUT_MS = 10 * 60_000;

export function callLlm(ctx: PluginContext, chosen: ModelRef | undefined) {
	return async (req: { system: string; prompt: string; signal?: AbortSignal }): Promise<string> => {
		const timeout = AbortSignal.timeout(CALL_TIMEOUT_MS);
		const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
		const model = pickModel(ctx, chosen);
		return ctx.complete({ ...(model ? { model } : {}), system: req.system, prompt: req.prompt, signal });
	};
}
