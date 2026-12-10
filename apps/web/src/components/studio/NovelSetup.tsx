import clsx from "clsx";
import { Ellipsis, LoaderCircle, Plus, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { showContextMenu } from "../../lib/contextMenu.ts";
import { confirmDialog } from "../../lib/dialogs.ts";
import { useT } from "../../lib/i18n.ts";
import { toast } from "../../lib/store.ts";
import { Badge, Button, Field, Input, Select, Textarea } from "../ui.tsx";
import type { StudioJob } from "./api.ts";
import { PaneLayout } from "./layout.tsx";
import { type ChapterMeta, type Novel, type NovelEditKind, novelApi } from "./novelApi.ts";
import { N } from "./novelCopy.ts";
import { WritingSettings, startJob } from "./NovelSide.tsx";
import { Face, PersonChip } from "./people.tsx";
import { WorkCover } from "./WorkCover.tsx";
import { activeJobs } from "./useNovel.ts";

type Key = keyof (typeof N)["zh"];

interface Props {
	workspace: string;
	work: string;
	novel: Novel;
	chapters: ChapterMeta[];
	jobs: StudioJob[];
	reload: () => void;
	setNovel: (n: Novel) => void;
	workName: string;
	title: string;
	genre: string;
}

type Field_ = { key: string; label: string; kind?: "text" | "area" | "number" | "status"; narrow?: boolean };

/** One record of a list (character, volume, event, foreshadow) as a form: edit the fields, then save. */
function Row({ fields, value, onSave, onDelete, onCancel }: { fields: Field_[]; value: Record<string, unknown>; onSave: (draft: Record<string, unknown>) => Promise<void>; onDelete?: () => Promise<void>; onCancel?: () => void }) {
	const t = useT(N);
	const [draft, setDraft] = useState<Record<string, unknown>>(value);
	useEffect(() => setDraft(value), [value]);
	const dirty = fields.some((f) => String(draft[f.key] ?? "") !== String(value[f.key] ?? ""));
	return (
		<div className="studio-card p-4">
			<div className="grid grid-cols-2 gap-2.5">
				{fields.map((f) => (
					<div key={f.key} className={f.kind === "area" || !f.narrow ? "col-span-2" : ""}>
						<Field label={f.label}>
							{f.kind === "area" ? (
								<Textarea rows={2} className="serif" value={String(draft[f.key] ?? "")} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />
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
			<div className="mt-3 flex justify-end gap-1.5">
				{onDelete && (
					<Button variant="danger" className="px-2.5 py-0.5 text-xs" onClick={() => void onDelete()}>
						<Trash2 className="size-3.5" />
						{t("remove")}
					</Button>
				)}
				{onCancel && (
					<Button variant="ghost" className="px-2.5 py-0.5 text-xs" onClick={onCancel}>
						{t("cancel")}
					</Button>
				)}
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

/** A paragraph of the book that reads like a page and turns into a text box when pointed at; saves when you leave it. */
function DocField({ label, value, placeholder, onSave }: { label: string; value: string; placeholder?: string; onSave: (v: string) => void }) {
	const [v, setV] = useState(value);
	const ref = useRef<HTMLTextAreaElement>(null);
	useEffect(() => setV(value), [value]);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${el.scrollHeight + 2}px`;
	}, [v]);
	return (
		<>
			<div className="sec-h">{label}</div>
			<textarea ref={ref} rows={1} className="doc-field" value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onSave(v)} />
		</>
	);
}

/** Characters as little biographies: read by default, a form only when you press edit. */
function CharacterCards({ p }: { p: Props }) {
	const t = useT(N);
	const def = LISTS.character;
	const [editing, setEditing] = useState<string | null>(null);
	const edit = async (action: "upsert" | "delete", item: Record<string, unknown>) => {
		const r = await novelApi.edit(p.workspace, p.work, "character", action, item);
		if (r) p.setNovel(r.novel);
	};
	const names = new Set(p.novel.characters.map((c) => c.name));
	return (
		<div>
			<div className="mb-3 flex items-center">
				<span className="flex-1 text-sm text-ink-500">{t("sectionCount", { n: p.novel.characters.length })}</span>
				<Button variant="outline" className="px-2.5 py-0.5 text-xs" onClick={() => void edit("upsert", def.blank)}>
					<Plus className="size-3.5" />
					{t("addCharacter")}
				</Button>
			</div>
			{p.novel.characters.length === 0 && <p className="text-xs text-ink-500">{t("empty")}</p>}
			<div className="grid gap-3.5 @3xl:grid-cols-2">
				{p.novel.characters.map((c) => {
					const rec = c as unknown as Record<string, unknown>;
					if (editing === c.id)
						return (
							<div key={c.id} className="@3xl:col-span-2">
								<Row
									fields={def.fields(t)}
									value={rec}
									onCancel={() => setEditing(null)}
									onSave={async (d) => {
										await edit("upsert", { ...d, id: c.id });
										setEditing(null);
									}}
									onDelete={async () => {
										if (await confirmDialog(c.name, { danger: true, confirmLabel: t("remove") })) await edit("delete", { id: c.id });
									}}
								/>
							</div>
						);
					const related = (c.relations ?? "").split(/[、,，;；\s]+/).filter((x) => x && names.has(x.replace(/[（(].*$/, "")));
					return (
						<div key={c.id} className="studio-card p-4">
							<div className="flex items-center gap-3.5">
								<Face name={c.name} size="lg" />
								<div className="min-w-0 flex-1">
									<div className="serif truncate text-lg font-bold text-[var(--prose)]">{c.name}</div>
									{c.role && <Badge>{c.role}</Badge>}
								</div>
								<button
									type="button"
									aria-label={t("more")}
									onClick={(e) => {
										const r = e.currentTarget.getBoundingClientRect();
										showContextMenu(r.right - 150, r.bottom + 4, [
											{ label: t("edit"), run: () => setEditing(c.id) },
											{ label: t("remove"), danger: true, run: () => void (async () => (await confirmDialog(c.name, { danger: true, confirmLabel: t("remove") })) && (await edit("delete", { id: c.id })))() },
										]);
									}}
									className="rounded-md p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100"
								>
									<Ellipsis className="size-4" />
								</button>
							</div>
							{c.profile && <p className="serif my-3.5 text-sm leading-[1.9] text-ink-300">{c.profile}</p>}
							{c.relations && (
								<div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-500">
									{t("relations")}
									{related.length > 0 ? related.map((n) => <PersonChip key={n} name={n.replace(/[（(].*$/, "")} />) : <span className="text-ink-400">{c.relations}</span>}
								</div>
							)}
							{c.status && <div className="mt-2 text-xs text-ink-500">{t("charNow", { s: c.status })}</div>}
						</div>
					);
				})}
			</div>
		</div>
	);
}

function ListBlock({ kind, p }: { kind: Exclude<NovelEditKind, "character">; p: Props }) {
	const t = useT(N);
	const def = LISTS[kind];
	const items = (p.novel[def.title] as unknown as Record<string, unknown>[]) ?? [];
	const edit = async (action: "upsert" | "delete", item: Record<string, unknown>) => {
		const r = await novelApi.edit(p.workspace, p.work, kind, action, item);
		if (r) p.setNovel(r.novel);
	};
	return (
		<div>
			<div className="mb-3 flex items-center">
				<span className="flex-1 text-sm text-ink-500">{t("sectionCount", { n: items.length })}</span>
				<Button variant="outline" className="px-2.5 py-0.5 text-xs" onClick={() => void edit("upsert", def.blank)}>
					<Plus className="size-3.5" />
					{t("add")}
				</Button>
			</div>
			<div className="space-y-2.5">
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
		</div>
	);
}

const STAGES = ["world", "volumes", "characters", "events"] as const;
const STAGE_LABEL = { world: "stageWorld", volumes: "stageVolumes", characters: "stageCharacters", events: "stageEvents" } as const;
type Tab = "overview" | "characters" | "volumes" | "events" | "foreshadows" | "writing";

/** The title page of the book: cover, title, the one-line premise and how far along it is, volume by volume. */
function Frontispiece({ p, planned }: { p: Props; planned: number }) {
	const t = useT(N);
	const words = p.chapters.reduce((n, c) => n + c.words, 0);
	const vols = p.novel.volumes.length ? p.novel.volumes : [{ id: "all", title: "", summary: "", startChapter: 1, endChapter: planned }];
	return (
		<div className="studio-card flex items-start gap-6 p-6 max-md:flex-col">
			<WorkCover name={p.workName} title={p.title} size="lg" />
			<div className="min-w-0 flex-1">
				<div className="serif text-[28px] leading-tight font-bold tracking-[0.04em] text-[var(--prose)]">{p.title}</div>
				<div className="mt-2.5 mb-3.5 flex flex-wrap gap-1.5">{p.genre && <Badge>{p.genre}</Badge>}</div>
				{p.novel.premise && <p className="serif mb-4 text-[14.5px] leading-[1.9] text-ink-300">{p.novel.premise}</p>}
				<div className="mb-1.5 flex justify-between text-xs text-ink-500">
					<span>{t("written", { n: p.chapters.length, w: words.toLocaleString() })}</span>
					<span>{t("planned", { n: planned })}</span>
				</div>
				<div className="flex h-2 gap-[3px]">
					{vols.map((v, i) => {
						const from = v.startChapter ?? 1;
						const to = v.endChapter ?? planned;
						const span = Math.max(1, to - from + 1);
						const done = p.chapters.filter((c) => c.number >= from && c.number <= to && c.words > 0).length;
						return (
							<div key={v.id} className={clsx("overflow-hidden bg-[rgb(var(--hair)/0.1)]", i === 0 && "rounded-l", i === vols.length - 1 && "rounded-r")} style={{ flex: span }}>
								<i className="block h-full bg-[var(--daiqing)]" style={{ width: `${Math.min(100, (done / span) * 100)}%` }} />
							</div>
						);
					})}
				</div>
				{p.novel.volumes.length > 0 && (
					<div className="mt-1.5 flex gap-[3px] text-xs text-ink-600">
						{p.novel.volumes.map((v) => (
							<span key={v.id} className="truncate" style={{ flex: Math.max(1, (v.endChapter ?? planned) - (v.startChapter ?? 1) + 1) }}>
								{v.title}
							</span>
						))}
					</div>
				)}
			</div>
		</div>
	);
}

/** The book's foundations: premise, blueprint, world, characters, volumes, events, foreshadows and the writing settings. */
export function NovelSetup(p: Props) {
	const t = useT(N);
	const [tab, setTab] = useState<Tab>("overview");
	const [idea, setIdea] = useState(p.novel.premise);
	const [chapters, setChapters] = useState(120);
	useEffect(() => setIdea((cur) => cur || p.novel.premise), [p.novel.premise]);
	const initRunning = activeJobs(p.jobs, p.work, "novel.init").length > 0;
	const fresh = p.novel.initDone.length === 0 && !p.novel.blueprint;
	const planned = Math.max(chapters, ...p.novel.volumes.map((v) => v.endChapter ?? 0), p.chapters.length);
	const saveText = async (patch: Record<string, unknown>) => {
		const r = await novelApi.save(p.workspace, p.work, patch);
		if (r) {
			p.setNovel(r.novel);
			toast(t("saved"));
		}
	};
	const regenMenu = (e: React.MouseEvent<HTMLElement>) => {
		const r = e.currentTarget.getBoundingClientRect();
		const seed = idea.trim() || p.novel.premise.trim();
		const run = (only?: (typeof STAGES)[number]) => {
			if (!seed) return toast(t("needIdea"), "error");
			void startJob(p, "novel.init", { ...(only ? { only } : {}), idea: seed, chapters }, t("started", { title: only ? t(STAGE_LABEL[only]) : t("regenAll") }));
		};
		showContextMenu(r.right - 190, r.bottom + 4, [{ label: t("regenAll"), run: () => run() }, ...STAGES.map((s) => ({ label: `${p.novel.initDone.includes(s) ? "✓ " : "　"}${t("regenOnly", { s: t(STAGE_LABEL[s]) })}`, run: () => run(s) }))]);
	};
	const counts = { characters: p.novel.characters.length, volumes: p.novel.volumes.length, events: p.novel.events.length, foreshadows: p.novel.foreshadows.length };
	const tabs: { id: Tab; label: string; count?: number }[] = [
		{ id: "overview", label: t("tabOverview") },
		{ id: "characters", label: t("characters"), count: counts.characters },
		{ id: "volumes", label: t("volumes"), count: counts.volumes },
		{ id: "events", label: t("events"), count: counts.events },
		{ id: "foreshadows", label: t("foreshadows"), count: counts.foreshadows },
		{ id: "writing", label: t("tabWriting") },
	];
	return (
		<PaneLayout
			title={t("setup")}
			accent="daiqing"
			meta={p.novel.initDone.length ? t("initDone", { s: p.novel.initDone.map((s) => t(STAGE_LABEL[s as (typeof STAGES)[number]] ?? "setup")).join("、") }) : undefined}
			actions={
				<Button variant="outline" disabled={initRunning} onClick={regenMenu}>
					{initRunning && <LoaderCircle className="size-3.5 animate-spin" />}
					{t("regen")}
				</Button>
			}
		>
			<div className="mx-auto max-w-[820px] p-4 @3xl:px-8 @3xl:py-7" data-accent="daiqing">
				<Frontispiece p={p} planned={planned} />
				<div role="tablist" className="mt-6 flex gap-0.5 overflow-x-auto border-b hairline">
					{tabs.map((x) => (
						<button
							key={x.id}
							type="button"
							role="tab"
							aria-selected={tab === x.id}
							onClick={() => setTab(x.id)}
							style={tab === x.id ? { color: "var(--acc)" } : undefined}
							className={clsx("-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors", tab === x.id ? "border-current font-semibold" : "border-transparent text-ink-500 hover:text-ink-200")}
						>
							{x.label}
							{x.count ? <span className="rounded-full bg-[rgb(var(--hair)/0.08)] px-1.5 text-xs leading-[18px] font-normal text-ink-300">{x.count}</span> : null}
						</button>
					))}
				</div>
				<div className="pt-5">
					{tab === "overview" && (
						<>
							{fresh && (
								<div className="studio-card mb-2 p-4">
									<span className="mb-1.5 block text-xs font-semibold text-ink-300">{t("idea")}</span>
									<Textarea rows={3} className="serif" value={idea} onChange={(e) => setIdea(e.target.value)} placeholder={t("ideaHint")} />
									<div className="mt-3 flex flex-wrap items-end gap-3">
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
								</div>
							)}
							<DocField label={t("premise")} value={p.novel.premise} onSave={(v) => void saveText({ premise: v })} />
							<DocField label={t("blueprint")} value={p.novel.blueprint} onSave={(v) => void saveText({ blueprint: v })} />
							<DocField label={t("worldview")} value={p.novel.worldview} onSave={(v) => void saveText({ worldview: v })} />
							<DocField label={t("style")} value={p.novel.style} onSave={(v) => void saveText({ style: v })} />
						</>
					)}
					{tab === "characters" && <CharacterCards p={p} />}
					{tab === "volumes" && <ListBlock kind="volume" p={p} />}
					{tab === "events" && <ListBlock kind="event" p={p} />}
					{tab === "foreshadows" && <ListBlock kind="foreshadow" p={p} />}
					{tab === "writing" && (
						<div className="max-w-md">
							<WritingSettings {...p} />
						</div>
					)}
				</div>
			</div>
		</PaneLayout>
	);
}
