import { useCallback, useEffect, useRef, useState } from "react";
import type { ServerFrame } from "@bambao/protocol";
import { onPluginChange, pluginCall, useStore } from "../../lib/store.ts";

/** Mirrors plugins/studio/src/works.ts; the plugin is the source of truth. */
export type WorkKind = "novel" | "comic" | "video";

export interface WorkMeta {
	schemaVersion: number;
	name: string;
	title: string;
	genre: string;
	description: string;
	kinds: WorkKind[];
	createdAt: number;
	updatedAt: number;
}

/** Mirrors plugins/studio/src/jobs.ts. */
export type JobStatus = "queued" | "running" | "paused" | "done" | "failed" | "cancelled";
export type JobCategory = "text" | "image" | "video" | "publish";

export interface StudioJob {
	id: string;
	workspace: string;
	work: string;
	kind: string;
	category: JobCategory;
	title: string;
	status: JobStatus;
	progress?: { done: number; total: number; note?: string };
	attempt: number;
	error?: string;
	needsUser?: boolean;
	createdAt: number;
	updatedAt: number;
	input: unknown;
	output?: unknown;
}

export type Section = "novel" | "comic" | "video" | "publish" | "tasks";

/** One studio rpc. Failures show as a toast (pluginCall) and resolve to undefined. */
export function studio<T>(workspace: string, method: string, params: Record<string, unknown> = {}): Promise<T | undefined> {
	return pluginCall<T>("studio", method, { workspace, ...params });
}

export const studioApi = {
	works: (ws: string) => studio<{ works: WorkMeta[] }>(ws, "works.list"),
	create: (ws: string, input: { title: string; genre?: string; kinds?: WorkKind[] }) => studio<{ work: WorkMeta }>(ws, "works.create", input),
	rename: (ws: string, name: string, title: string) => studio<{ work: WorkMeta }>(ws, "works.rename", { name, title }),
	remove: (ws: string, name: string) => studio<{ ok: boolean }>(ws, "works.delete", { name }),
	jobs: (ws: string) => studio<{ jobs: StudioJob[] }>(ws, "jobs.list"),
	jobAction: (ws: string, action: "pause" | "resume" | "cancel" | "retry", id: string) => studio<{ job: StudioJob }>(ws, `jobs.${action}`, { id }),
};

/** Re-runs `load` now and whenever the studio plugin reports changed data. */
export function useStudioData<T>(load: () => Promise<T | undefined>, deps: unknown[]): { data: T | undefined; reload: () => void } {
	const [data, setData] = useState<T | undefined>(undefined);
	const loadRef = useRef(load);
	loadRef.current = load;
	const reload = useCallback(() => void loadRef.current().then((d) => d !== undefined && setData(d)), []);
	useEffect(() => {
		setData(undefined);
		reload();
		return onPluginChange("studio", reload);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, deps);
	return { data, reload };
}

/** The workspace's jobs, kept current from the plugin's live `jobs` topic. */
export function useStudioJobs(workspace: string | undefined): StudioJob[] {
	const client = useStore((s) => s.client);
	const [jobs, setJobs] = useState<StudioJob[]>([]);
	useEffect(() => {
		if (!client || !workspace) {
			setJobs([]);
			return;
		}
		let dead = false;
		const first = () => void studioApi.jobs(workspace).then((r) => r && !dead && setJobs(r.jobs));
		first();
		const off = client.onFrame((f: ServerFrame) => {
			if (f.type !== "plugin.event" || f.plugin !== "studio" || f.topic !== "jobs") return;
			const job = (f.data as { job?: StudioJob }).job;
			if (!job || job.workspace !== workspace) return;
			setJobs((cur) => [job, ...cur.filter((j) => j.id !== job.id)].sort((a, b) => b.createdAt - a.createdAt));
		});
		const unwatch = client.watch("studio", "jobs");
		const offState = client.onState((s) => s === "open" && first());
		return () => {
			dead = true;
			off();
			unwatch();
			offState();
		};
	}, [client, workspace]);
	return jobs;
}
