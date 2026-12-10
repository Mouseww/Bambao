import type { ComponentType } from "react";
import type { Section, StudioJob, WorkMeta } from "./api.ts";
import { ComicPane, ComicSubList } from "./ComicPane.tsx";
import { NovelPane, NovelSubList } from "./NovelPane.tsx";
import { PublishPane } from "./PublishPane.tsx";
import { VideoPane } from "./VideoPane.tsx";

export interface PaneProps {
	workspace: string;
	work: WorkMeta;
	/** The picked chapter, page or clip in the left column, if any. */
	item: string | null;
	jobs: StudioJob[];
}

export interface SubListProps {
	workspace: string;
	work: string;
	item: string | null;
	onPick: (id: string) => void;
	jobs: StudioJob[];
}

/** A studio section: the middle pane, plus an optional list for the left column (chapters, pages, clips). */
export interface SectionModule {
	Pane: ComponentType<PaneProps>;
	SubList?: ComponentType<SubListProps>;
}

/** Filled in by each milestone: novel, comic, video, publish. A section without an entry shows "coming soon". */
export const SECTION_MODULES: Partial<Record<Exclude<Section, "tasks">, SectionModule>> = {
	novel: { Pane: NovelPane, SubList: NovelSubList },
	comic: { Pane: ComicPane, SubList: ComicSubList },
	video: { Pane: VideoPane },
	publish: { Pane: PublishPane },
};
