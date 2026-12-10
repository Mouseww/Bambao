import { LoaderCircle, Plus, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { confirmDialog } from "../../lib/dialogs.ts";
import { toast } from "../../lib/store.ts";
import { Badge, Button, Field, Input, Select, Textarea } from "../ui.tsx";
import type { StudioJob } from "./api.ts";
import { type ChapterMeta, type Novel, type NovelEditKind, novelApi } from "./novelApi.ts";
import { N } from "./novelCopy.ts";

type Key = keyof (typeof N)["zh"];
import { PaneLayout } from "./layout.tsx";
import { ForeshadowPanel, WritingSettings, startJob } from "./NovelSide.tsx";
import { activeJobs } from "./useNovel.ts";

interface Props {
	workspace: string;
	work: string;
	novel: Novel;
	chapters: ChapterMeta[];
	jobs: StudioJob[];
	reload: () => void;
	setNovel: (n: Novel) => void;
}

type Field_ = { key: string; label: string; kind?: "text" | "area" | "number" | "status"; narrow?: boolean };

/** One record of a list (character, volume, event, foreshadow): edit the fields, then save. */
function Row({ fields, value, onSave, onDelete }: { fields: Field_[]; value: Record<string, unknown>; onSave: (draft: Record<string, unknown>) => Promise<void>; onDelete: () => Promise<void> }) {
	const t = useT(N);
	const [draft, setDraft] = useState<Record<string, unknown>>(value);
	useEffect(() => setDraft(value), [value]);
	const dirty = fields.some((f) => String(draft[f.key] ?? "") !== String(value[f.key] ?? ""));
	return (
		<div className="rounded-xl border hairline bg-ink-900 p-3">
			<div className="grid grid-cols-2 gap-2.5 @3xl:grid-cols-4">
				{fields.map((f) => (
					<div key={f.key} className={f.kind === "area" ? "col-span-2 @3xl:col-span-4" : f.narrow ? "" : "col-span-2"}>
						<Field label={f.label}>
							{f.kind === "area" ? (
								<Textarea rows={2} value={String(draft[f.key] ?? "")} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />
							) : f.kind === "status" ? (
								<Select value={String(draft[f.key] ?? "")} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}>
									<option value="planned">{t("evPlanned")}</option>
									<option value="done">{t("evDone")}</option>
								</Select>
							) : (
								<Input type={f.kind === "number" ? "number" : "text"} min={f.kind === "number" ? 1 : undefined} value={String(draft[f.key] ?? "")} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />
							)}
						</Field>
					</div>
				))}
			</div>
			<div className="mt-2.5 flex justify-end gap-1.5">
				<Button variant="danger" className="px-2.5 py-0.5 text-xs" onClick={() => void onDelete()}>
					<Trash2 className="size-3.5" />
					{t("remove")}
				</Button>
				{dirty && (
					<Button variant="accent" className="px-2.5 py-0.5 text-xs" onClick={() => void onSave(draft)}>
						{t("save")}
					</Button>
				)}
			</div>
		</div>
	);
}

const LISTS: Record<NovelEditKind, { title: "characters" | "volumes" | "events" | "foreshadows"; blank: Record<string, unknown>; fields: (t: (k: Key) => string) => Field_[] }> = {
	character: {
		title: "characters",
		blank: { name: "新角色", role: "配角" },
		fields: (t) => [
			{ key: "name", label: t("name"), narrow: true },
			{ key: "role", label: t("role"), narrow: true },
			{ key: "profile", label: t("profile"), kind: "area" },
			{ key: "relations", label: t("relations") },
			{ key: "status", label: t("curStatus") },
		],
	},
	volume: {
		title: "volumes",
		blank: { title: "新分卷" },
		fields: (t) => [
			{ key: "title", label: t("volTitle") },
			{ key: "startChapter", label: t("volFrom"), kind: "number", narrow: true },
			{ key: "endChapter", label: t("volTo"), kind: "number", narrow: true },
			{ key: "summary", label: t("volSummary"), kind: "area" },
		],
	},
	event: {
		title: "events",
		blank: { title: "新事件" },
		fields: (t) => [
			{ key: "title", label: t("evTitle") },
			{ key: "chapter", label: t("evChapter"), kind: "number", narrow: true },
			{ key: "status", label: t("evDone"), kind: "status", narrow: true },
			{ key: "summary", label: t("evSummary"), kind: "area" },
		],
	},
	foreshadow: {
		title: "foreshadows",
		blank: { title: "新伏笔" },
		fields: (t) => [
			{ key: "title", label: t("fsTitle") },
			{ key: "plantedChapter", label: t("fsPlanted"), kind: "number", narrow: true },
			{ key: "expectedChapter", label: t("fsExpected"), kind: "number", narrow: true },
			{ key: "detail", label: t("fsDetail"), kind: "area" },
		],
	},
};

function Block({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
	return (
		<section className="mb-6">
			<div className="mb-2 flex items-center gap-2">
				<h2 className="flex-1 text-sm font-semibold text-ink-200">{title}</h2>
				{actions}
			</div>
			{children}
		</section>
	);
}

function TextBlock({ label, value, rows, onSave }: { label: string; value: string; rows: number; onSave: (v: string) => void }) {
	const [v, setV] = useState(value);
	useEffect(() => setV(value), [value]);
	return (
		<Field label={label}>
			<Textarea rows={rows} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onSave(v)} />
		</Field>
	);
}

function ListBlock({ kind, p }: { kind: NovelEditKind; p: Props }) {
	const t = useT(N);
	const def = LISTS[kind];
	const items = (p.novel[def.title] as unknown as Record<string, unknown>[]) ?? [];
	const edit = async (action: "upsert" | "delete", item: Record<string, unknown>) => {
		const r = await novelApi.edit(p.workspace, p.work, kind, action, item);
		if (r) p.setNovel(r.novel);
	};
	return (
		<Block
			title={`${t(def.title)}${items.length ? ` · ${items.length}` : ""}`}
			actions={
				<Button variant="outline" className="px-2.5 py-0.5 text-xs" onClick={() => void edit("upsert", def.blank)}>
					<Plus className="size-3.5" />
					{t("add")}
				</Button>
			}
		>
			<div className="space-y-2">
				{items.length === 0 && <p className="text-xs text-ink-500">{t("empty")}</p>}
				{items.map((it) => (
					<Row
						key={String(it.id)}
						fields={def.fields(t)}
						value={it}
						onSave={(d) => edit("upsert", { ...d, id: it.id })}
						onDelete={async () => {
							if (await confirmDialog(String(it.name ?? it.title ?? ""), { danger: true, confirmLabel: t("remove") })) await edit("delete", { id: it.id });
						}}
					/>
				))}
			</div>
		</Block>
	);
}

const STAGES = ["world", "volumes", "characters", "events"] as const;
const STAGE_LABEL = { world: "stageWorld", volumes: "stageVolumes", characters: "stageCharacters", events: "stageEvents" } as const;

/** The book's foundations: idea, blueprint, world, volumes, characters, events, foreshadows. */
export function NovelSetup(p: Props) {
	const t = useT(N);
	const [idea, setIdea] = useState(p.novel.premise);
	const [chapters, setChapters] = useState(120);
	useEffect(() => setIdea((cur) => cur || p.novel.premise), [p.novel.premise]);
	const initRunning = activeJobs(p.jobs, p.work, "novel.init").length > 0;
	const saveText = async (patch: Record<string, unknown>) => {
		const r = await novelApi.save(p.workspace, p.work, patch);
		if (r) {
			p.setNovel(r.novel);
			toast(t("saved"));
		}
	};
	const side = (
		<>
			<WritingSettings {...p} />
			<ForeshadowPanel {...p} />
		</>
	);
	return (
		<PaneLayout title={t("setup")} meta={p.novel.initDone.length ? t("initDone", { s: p.novel.initDone.map((s) => t(STAGE_LABEL[s as (typeof STAGES)[number]] ?? "setup")).join("、") }) : undefined} side={side}>
			<div className="mx-auto max-w-3xl p-4 @3xl:p-6">
				<Block title={t("idea")}>
					<Textarea rows={3} value={idea} onChange={(e) => setIdea(e.target.value)} placeholder={t("ideaHint")} />
					<div className="mt-2 flex flex-wrap items-end gap-2">
						<div className="w-32">
							<Field label={t("plannedChapters")}>
								<Input type="number" min={10} max={3000} value={chapters} onChange={(e) => setChapters(Math.max(10, Number(e.target.value) || 10))} />
							</Field>
						</div>
						<Button variant="accent" disabled={initRunning || !idea.trim()} onClick={() => void startJob(p, "novel.init", { idea, chapters }, t("started", { title: t("initAll") }))}>
							{initRunning && <LoaderCircle className="size-3.5 animate-spin" />}
							{t("initAll")}
						</Button>
					</div>
					<div className="mt-2 flex flex-wrap items-center gap-1.5">
						<span className="text-xs text-ink-500">{t("initRedo")}</span>
						{STAGES.map((s) => (
							<Button key={s} variant="outline" className="px-2.5 py-0.5 text-xs" disabled={initRunning} onClick={() => void startJob(p, "novel.init", { only: s, idea: idea || undefined, chapters }, t("started", { title: t(STAGE_LABEL[s]) }))}>
								{t(STAGE_LABEL[s])}
								{p.novel.initDone.includes(s) && <Badge tone="moss">✓</Badge>}
							</Button>
						))}
					</div>
				</Block>
				<div className="mb-6 space-y-3">
					<TextBlock label={t("premise")} value={p.novel.premise} rows={3} onSave={(v) => void saveText({ premise: v })} />
					<TextBlock label={t("blueprint")} value={p.novel.blueprint} rows={8} onSave={(v) => void saveText({ blueprint: v })} />
					<TextBlock label={t("worldview")} value={p.novel.worldview} rows={8} onSave={(v) => void saveText({ worldview: v })} />
					<TextBlock label={t("style")} value={p.novel.style} rows={3} onSave={(v) => void saveText({ style: v })} />
				</div>
				<ListBlock kind="volume" p={p} />
				<ListBlock kind="character" p={p} />
				<ListBlock kind="event" p={p} />
				<ListBlock kind="foreshadow" p={p} />
			</div>
		</PaneLayout>
	);
}
