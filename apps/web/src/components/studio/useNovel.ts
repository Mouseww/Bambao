import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { onPluginChange } from "../../lib/store.ts";
import type { StudioJob } from "./api.ts";
import { type ChapterMeta, type Novel, novelApi } from "./novelApi.ts";

export interface NovelState {
	novel: Novel | undefined;
	chapters: ChapterMeta[];
	reload: () => void;
	setNovel: (n: Novel) => void;
}

/** The book and its chapter list; refetched when the plugin reports a change or one of the book's jobs finishes. */
export function useNovel(workspace: string, work: string, jobs: StudioJob[]): NovelState {
	const [novel, setNovel] = useState<Novel | undefined>();
	const [chapters, setChapters] = useState<ChapterMeta[]>([]);
	const seq = useRef(0);
	const reload = useCallback(() => {
		const mine = ++seq.current;
		void novelApi.get(workspace, work).then((r) => {
			if (!r || mine !== seq.current) return;
			setNovel(r.novel);
			setChapters(r.chapters);
		});
	}, [workspace, work]);
	useEffect(() => {
		setNovel(undefined);
		setChapters([]);
		reload();
		return onPluginChange("studio", reload);
	}, [reload]);
	// A finished job changed files on disk.
	const finished = useMemo(
		() =>
			jobs
				.filter((j) => j.work === work && (j.status === "done" || j.status === "failed"))
				.map((j) => `${j.id}:${j.status}`)
				.join(","),
		[jobs, work],
	);
	useEffect(() => {
		if (finished) reload();
	}, [finished, reload]);
	return { novel, chapters, reload, setNovel };
}

/** Jobs of this work that are still going, optionally narrowed to one kind and chapter. */
export function activeJobs(jobs: StudioJob[], work: string, kind?: string, chapter?: number): StudioJob[] {
	return jobs.filter((j) => {
		if (j.work !== work || (j.status !== "running" && j.status !== "queued")) return false;
		if (kind && j.kind !== kind) return false;
		if (chapter === undefined) return true;
		const i = j.input as { number?: number; chapter?: number } | undefined;
		return i?.number === chapter || i?.chapter === chapter;
	});
}
