import clsx from "clsx";
import { Check, Crown, FolderOpen, LoaderCircle, Pencil, Plus, X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useT } from "../../lib/i18n.ts";
import { confirmDialog } from "../../lib/dialogs.ts";
import { call, useStore } from "../../lib/store.ts";
import { Button, Input } from "../ui.tsx";
import { BotEditor } from "./BotEditor.tsx";
import { type Bot, botById, type Group, type GroupAccess, type GroupMode, groupsApi } from "./api.ts";
import { BotTile } from "./BotTile.tsx";
import { C } from "./copy.ts";
import { P } from "./copy-polish.ts";
import { M } from "./messages.ts";

type Patch = Parameters<typeof groupsApi.update>[1];
type SaveState = "idle" | "saving" | "saved" | "failed";

interface SettingsPageProps {
	group: Group;
	bots: Bot[];
	dir: string;
	/** Called after the group was deleted. */
	onRemoved?: () => void;
}

/** The group's settings as a tab: every change is saved as soon as it is made, grouped by how often people need it. */
export function SettingsPage({ group, bots, dir, onRemoved }: SettingsPageProps) {
	const t = useT(M);
	const c = useT(C);
	const p = useT(P);
	// Changes shown at once, until the refreshed group arrives from the server.
	const [local, setLocal] = useState<Patch>({});
	const [state, setState] = useState<SaveState>("idle");
	const [editing, setEditing] = useState<Bot | "new" | null>(null);
	useEffect(() => setLocal({}), [group]);
	const g = { ...group, ...local };

	const save = async (patch: Patch) => {
		setLocal((l) => ({ ...l, ...patch }));
		setState("saving");
		const r = await groupsApi.update(group.id, patch);
		setState(r ? "saved" : "failed");
		if (!r) setLocal({});
	};
	const remove = async () => {
		if (!(await confirmDialog(t("removeConfirm", { name: group.name }), { danger: true }))) return;
		if (await groupsApi.remove(group.id)) onRemoved?.();
	};

	if (editing) return <BotEditor bot={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} onSaved={(b) => editing === "new" && void save({ members: [...g.members, b.id] })} />;

	return (
		<div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
			<div className="mx-auto max-w-2xl space-y-6">
				<SaveStatus state={state} />
				<Section title={p("sBasic")}>
					<TextRow label={t("groupName")} value={g.name} maxLength={40} onCommit={(name) => name.trim() && void save({ name: name.trim() })} />
					<TextRow label={t("topic")} hint={t("topicHint")} value={g.topic} maxLength={200} onCommit={(topic) => void save({ topic })} />
				</Section>
				<MembersSection group={g} bots={bots} onChange={(members) => void save({ members })} onEdit={setEditing} />
				<Section title={p("sReply")}>
					<div className="p-3">
						<Choice value={g.mode} onChange={(mode: GroupMode) => void save({ mode })} options={[{ value: "host", title: t("modeHost"), hint: t("modeHostHint") }, { value: "all", title: t("modeAll"), hint: t("modeAllHint") }, { value: "mention", title: c("modeMention"), hint: c("modeMentionHint") }]} />
					</div>
				</Section>
				<AccessSection group={g} onSave={(patch) => void save(patch)} />
				<Section title={p("sAdvanced")}>
					<NumberRow label={t("maxHops")} hint={t("maxHopsHint")} value={g.maxHops} min={1} max={20} onCommit={(maxHops) => void save({ maxHops })} />
					<NumberRow label={t("concurrency")} hint={t("concurrencyHint")} value={g.concurrency ?? 3} min={1} max={6} onCommit={(concurrency) => void save({ concurrency })} />
					<Row label={t("folder")} hint={<span className="font-mono">{dir}</span>}>
						<Button variant="ghost" onClick={() => void call((cl) => cl.rpc("system.openIn", { app: "files", path: dir }))}>
							<FolderOpen className="size-3.5" />
							{p("openFolder")}
						</Button>
					</Row>
				</Section>
				<Section>
					<Row label={g.archived ? p("unarchiveGroup") : p("archiveGroup")} hint={p("archiveHint")}>
						<Button variant="outline" onClick={() => void save({ archived: !g.archived })}>
							{g.archived ? p("unarchiveGroup") : t("archive")}
						</Button>
					</Row>
					<Row label={<span className="text-rose-400">{p("deleteGroup")}</span>} hint={p("deleteHint")}>
						<Button variant="danger" onClick={() => void remove()}>
							{t("remove")}
						</Button>
					</Row>
				</Section>
			</div>
		</div>
	);
}

function SaveStatus({ state }: { state: SaveState }) {
	const p = useT(P);
	if (state === "idle") return null;
	return (
		<div className={clsx("flex items-center justify-end gap-1.5 text-xs", state === "failed" ? "text-rose-400" : state === "saved" ? "text-moss-400" : "text-ink-500")}>
			{state === "saving" ? <LoaderCircle className="size-3.5 animate-spin" /> : state === "saved" ? <Check className="size-3.5" /> : null}
			{state === "saving" ? p("saving") : state === "saved" ? p("saved") : p("saveFailed")}
		</div>
	);
}

function MembersSection({ group, bots, onChange, onEdit }: { group: Group; bots: Bot[]; onChange: (members: string[]) => void; onEdit: (b: Bot | "new") => void }) {
	const t = useT(M);
	const p = useT(P);
	const members = group.members;
	const outside = bots.filter((b) => !members.includes(b.id));
	const iconBtn = "rounded-md p-1 text-ink-500 hover:bg-ink-800 hover:text-ink-200";
	return (
		<Section title={p("sMembers")}>
			{members.length === 0 && <p className="px-4 py-3 text-sm text-ink-500">{t("noMembers")}</p>}
			{members.map((id, i) => {
				const b = botById(bots, id);
				if (!b) return null;
				return (
					<div key={id} className="group/row flex items-center gap-3 px-4 py-2.5">
						<BotTile bot={b} size="lg" badge={false} />
						<span className="min-w-0 flex-1">
							<span className="flex items-center gap-1.5 text-sm text-ink-100">
								{b.name}
								{i === 0 && group.mode === "host" && <span className="rounded bg-ink-800 px-1.5 text-xs text-ink-300">{t("host")}</span>}
							</span>
							<span className="block truncate text-xs text-ink-500">{b.intro}</span>
						</span>
						{i > 0 && group.mode === "host" && (
							<button type="button" title={t("makeHost")} aria-label={t("makeHost")} onClick={() => onChange([id, ...members.filter((x) => x !== id)])} className={clsx(iconBtn, "opacity-0 group-hover/row:opacity-100 max-md:opacity-100")}>
								<Crown className="size-3.5" />
							</button>
						)}
						<button type="button" title={t("editBot")} aria-label={t("editBot")} onClick={() => onEdit(b)} className={clsx(iconBtn, "opacity-0 group-hover/row:opacity-100 max-md:opacity-100")}>
							<Pencil className="size-3.5" />
						</button>
						<button type="button" title={t("removeMember")} aria-label={t("removeMember")} onClick={() => onChange(members.filter((x) => x !== id))} className={iconBtn}>
							<X className="size-3.5" />
						</button>
					</div>
				);
			})}
			<div className="flex flex-wrap gap-1.5 px-4 py-3">
				{outside.map((b) => (
					<button key={b.id} type="button" onClick={() => onChange([...members, b.id])} className="inline-flex items-center gap-1 rounded-full border border-ink-700 px-2.5 py-1 text-xs text-ink-300 hover:border-ink-500 hover:text-ink-100" title={b.intro}>
						<Plus className="size-3" />
						<BotTile bot={b} size="xs" badge={false} />
						{b.name}
					</button>
				))}
				<button type="button" onClick={() => onEdit("new")} className="inline-flex items-center gap-1 rounded-full border border-dashed border-ink-700 px-2.5 py-1 text-xs text-ink-400 hover:border-ink-500 hover:text-ink-100">
					<Plus className="size-3" />
					{t("newBot")}
				</button>
			</div>
		</Section>
	);
}

export function AccessSection({ group, onSave }: { group: Group; onSave: (patch: Patch) => void }) {
	const t = useT(M);
	const p = useT(P);
	const workspaces = useStore((s) => s.workspaces);
	const projects = group.projects ?? [];
	return (
		<Section title={p("sAccess")} id="group-access">
			<div className="p-3">
				<Choice
					value={group.access}
					onChange={(access: GroupAccess) => onSave({ access })}
					options={[
						{ value: "readonly", title: t("accessReadonly"), hint: t("accessReadonlyHint") },
						{ value: "edits", title: t("accessEdits"), hint: t("accessEditsHint") },
						{ value: "full", title: t("accessFull"), hint: t("accessFullHint") },
					]}
				/>
			</div>
			<Row label={t("network")} hint={t("networkHint")}>
				<Switch value={group.network !== false} onChange={(network) => onSave({ network })} label={t("network")} />
			</Row>
			<Row label={t("mcp")} hint={t("mcpHint")}>
				<Switch value={group.mcp === true} onChange={(mcp) => onSave({ mcp })} label={t("mcp")} />
			</Row>
			<div className="px-4 py-3">
				<div className="text-sm text-ink-100">{t("projects")}</div>
				<div className="mb-2 text-xs text-ink-500">{t("projectsHint")}</div>
				{workspaces.length ? (
					<div className="max-h-40 space-y-1 overflow-y-auto">
						{workspaces.map((w) => (
							<label key={w.id} className="flex cursor-pointer items-center gap-2 text-sm text-ink-200" title={w.path}>
								<input type="checkbox" checked={projects.includes(w.id)} onChange={(e) => onSave({ projects: e.target.checked ? [...projects, w.id] : projects.filter((x) => x !== w.id) })} />
								<span className="truncate">{w.name}</span>
							</label>
						))}
					</div>
				) : (
					<p className="text-xs text-ink-500">{t("projectsNone")}</p>
				)}
			</div>
		</Section>
	);
}

function Section({ title, id, children }: { title?: string; id?: string; children: ReactNode }) {
	return (
		<section id={id} className="scroll-mt-4">
			{title && <h3 className="mb-2 text-sm font-semibold text-ink-100">{title}</h3>}
			<div className="divide-y divide-[rgb(var(--hair)/0.06)] overflow-hidden rounded-xl border border-[rgb(var(--hair)/0.1)]">{children}</div>
		</section>
	);
}

function Row({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
	return (
		<div className="flex items-center gap-3 px-4 py-3">
			<div className="min-w-0 flex-1">
				<div className="text-sm text-ink-100">{label}</div>
				{hint && <div className="truncate text-xs text-ink-500">{hint}</div>}
			</div>
			{children}
		</div>
	);
}

/** A text field that saves when it loses focus or Enter is pressed, not on every key. */
function TextRow({ label, hint, value, maxLength, onCommit }: { label: string; hint?: string; value: string; maxLength: number; onCommit: (v: string) => void }) {
	const [draft, setDraft] = useState(value);
	useEffect(() => setDraft(value), [value]);
	const commit = () => draft !== value && onCommit(draft);
	return (
		<Row label={label} hint={hint}>
			<div className="w-72 shrink-0 max-sm:w-40">
				<Input value={draft} maxLength={maxLength} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
			</div>
		</Row>
	);
}

function NumberRow({ label, hint, value, min, max, onCommit }: { label: string; hint: string; value: number; min: number; max: number; onCommit: (v: number) => void }) {
	const [draft, setDraft] = useState(String(value));
	useEffect(() => setDraft(String(value)), [value]);
	const commit = () => {
		const n = Math.min(max, Math.max(min, Math.round(Number(draft)) || min));
		setDraft(String(n));
		if (n !== value) onCommit(n);
	};
	return (
		<Row label={label} hint={hint}>
			<div className="w-20 shrink-0">
				<Input type="number" min={min} max={max} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
			</div>
		</Row>
	);
}

function Switch({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label: string }) {
	return (
		<button type="button" role="switch" aria-checked={value} aria-label={label} onClick={() => onChange(!value)} className={clsx("relative h-[18px] w-8 shrink-0 rounded-full transition-colors", value ? "bg-moss-400" : "bg-ink-700")}>
			<span className={clsx("absolute top-0.5 size-3.5 rounded-full bg-white shadow transition-[left]", value ? "left-4" : "left-0.5")} />
		</button>
	);
}

interface ChoiceProps<T extends string> {
	value: T;
	onChange: (v: T) => void;
	options: { value: T; title: string; hint: string }[];
}

/** Two or three side-by-side options with a line of explanation each. */
function Choice<T extends string>({ value, onChange, options }: ChoiceProps<T>) {
	return (
		<div className="grid grid-cols-3 gap-2 max-sm:grid-cols-1">
			{options.map((o) => (
				<button
					key={o.value}
					type="button"
					aria-pressed={value === o.value}
					onClick={() => value !== o.value && onChange(o.value)}
					className={clsx("rounded-xl border px-3 py-2 text-left transition-colors", value === o.value ? "border-ink-400 bg-ink-850" : "border-ink-700 hover:border-ink-500")}
				>
					<span className="block text-sm text-ink-100">{o.title}</span>
					<span className="block text-xs text-ink-500">{o.hint}</span>
				</button>
			))}
		</div>
	);
}
