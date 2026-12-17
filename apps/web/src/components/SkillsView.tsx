import clsx from "clsx";
import { confirmDialog } from "../lib/dialogs.ts";
import { FileArchive, LoaderCircle, Plus, Power, RefreshCw, Save, Search, Sparkles, Store, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SkillDocument, SkillImportResult, SkillInfo } from "@bambao/protocol";
import { defineMessages, useT } from "../lib/i18n.ts";
import { pluginCall, toast } from "../lib/store.ts";
import { useIsMobile } from "../lib/viewport.ts";
import { Badge, Button, Empty, Field, Input, Modal, PageHeader, Textarea } from "./ui.tsx";
import { SkillMarket } from "./SkillMarket.tsx";
import { CopyBodyButton, DiscoverTabs, OriginPanel, TokenPanel, TrashPanel } from "./SkillsExtras.tsx";
import { SkillsParity } from "./SkillsParity.tsx";

const M = defineMessages({
	zh: {
		scopeBuiltin: "Bambao 内置",
		scopePrometheus: "Bambao 技能库",
		scopeUser: "用户（~/.pi/agent/skills）",
		scopeProject: "项目（.pi/skills）",
		title: "技能",
		subtitle: "Agent Skills（SKILL.md）：模型依据描述按需加载，也可通过 /skill:名称 手动调用",
		newSkill: "新建技能",
		disabled: "已停用",
		manualOnly: "仅手动",
		noSkills: "暂无技能",
		emptyTitle: "还没有技能",
		emptyBody: "技能是一份 SKILL.md 说明书，模型会在需要时依据描述自动加载。",
		user: "用户",
		builtin: "内置",
		project: "项目",
		noDescription: "（无描述）",
		path: "路径",
		readOnlyHint: "该技能由 PI 的技能文件管理，请直接编辑上述文件。",
		builtinHint: "Bambao 自带的技能，让模型了解这个应用本身。平时只有描述会进入上下文，正文在相关时才被读取。每次启动会恢复为随版本内容，不可编辑，可停用。",
		saved: "已保存技能 {name}",
		confirmDelete: "删除技能「{name}」？会先放进回收站，30 天内可以恢复。",
		deleted: "已移入回收站：{name}",
		tabMine: "我的技能",
		tabDiscover: "发现",
		tabTrash: "回收站",
		searchPlaceholder: "搜索名称或描述",
		fAll: "全部",
		fOn: "已启用",
		fOff: "已停用",
		fManual: "仅手动",
		fUpdate: "有更新",
		checkAll: "检查更新",
		updatesFound: "{n} 个技能有更新",
		noUpdates: "都是最新的",
		groupTokens: "常驻约 {n} tokens",
		updateTag: "有更新",
		modifiedTag: "已改",
		loading: "加载中…",
		delete: "删除",
		disabledToast: "已停用 {name}",
		enabledToast: "已启用 {name}",
		disable: "停用",
		enable: "启用",
		save: "保存",
		created: "已创建技能 {name}",
		name: "名称",
		nameInvalid: "仅限小写字母、数字与单个连字符，最长 64 字符",
		nameHint: "小写字母、数字与连字符，如 pdf-tools",
		description: "描述",
		descriptionHint: "模型依据描述决定何时调用",
		descriptionPlaceholder: "处理 PDF：提取文本、合并、拆分。当用户提到 PDF 文件时使用。",
		body: "正文（Markdown）",
		bodyPlaceholder: "# 使用说明",
		allowModel: "允许模型自动调用",
		cancel: "取消",
		create: "创建",
		market: "技能市场",
		importZip: "导入压缩包",
		importBusy: "导入中…",
		zipTooBig: "压缩包过大（上限 20MB）",
		zipOnly: "请选择 .zip 压缩包",
		imported: "已导入技能 {name}",
		skippedOne: "未导入 {name}：{reason}",
	},
	en: {
		scopeBuiltin: "Built in",
		scopePrometheus: "Bambao skills",
		scopeUser: "User (~/.pi/agent/skills)",
		scopeProject: "Project (.pi/skills)",
		title: "Skills",
		subtitle: "Agent Skills (SKILL.md): loaded on demand based on their description, or invoked manually with /skill:name",
		newSkill: "New skill",
		disabled: "Disabled",
		manualOnly: "Manual only",
		noSkills: "No skills",
		emptyTitle: "No skills yet",
		emptyBody: "A skill is a SKILL.md guide the model loads automatically when its description matches the task.",
		user: "User",
		builtin: "Built in",
		project: "Project",
		noDescription: "(No description)",
		path: "Path",
		readOnlyHint: "This skill is managed by PI's skill files. Edit the file above directly.",
		builtinHint: "Ships with Bambao so the model knows about the app itself. Only the description sits in context; the body is read when relevant. Restored to the shipped text on every start, so it is read-only, but you can disable it.",
		saved: "Saved skill {name}",
		confirmDelete: "Delete skill \"{name}\"? It goes to the trash first and can be restored for 30 days.",
		deleted: "Moved to the trash: {name}",
		tabMine: "My skills",
		tabDiscover: "Discover",
		tabTrash: "Trash",
		searchPlaceholder: "Search name or description",
		fAll: "All",
		fOn: "Enabled",
		fOff: "Disabled",
		fManual: "Manual only",
		fUpdate: "Updates",
		checkAll: "Check for updates",
		updatesFound: "{n} skills have updates",
		noUpdates: "Everything is up to date",
		groupTokens: "~{n} tokens always loaded",
		updateTag: "Update",
		modifiedTag: "Edited",
		loading: "Loading…",
		delete: "Delete",
		disabledToast: "Disabled {name}",
		enabledToast: "Enabled {name}",
		disable: "Disable",
		enable: "Enable",
		save: "Save",
		created: "Created skill {name}",
		name: "Name",
		nameInvalid: "Lowercase letters, digits and single hyphens only, up to 64 characters",
		nameHint: "Lowercase letters, digits and hyphens, e.g. pdf-tools",
		description: "Description",
		descriptionHint: "The model uses this to decide when to invoke the skill",
		descriptionPlaceholder: "Work with PDFs: extract text, merge, split. Use when the user mentions PDF files.",
		body: "Body (Markdown)",
		bodyPlaceholder: "# Instructions",
		allowModel: "Allow the model to invoke automatically",
		cancel: "Cancel",
		create: "Create",
		market: "Skill market",
		importZip: "Import .zip",
		importBusy: "Importing…",
		zipTooBig: "Archive is too large (20MB max)",
		zipOnly: "Choose a .zip archive",
		imported: "Imported skill {name}",
		skippedOne: "Not imported {name}: {reason}",
	},
});

const MAX_ZIP_BYTES = 20 * 1024 * 1024;

function fileToBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onerror = () => reject(reader.error ?? new Error("read failed"));
		reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
		reader.readAsDataURL(file);
	});
}

const NAME_RE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,63}$/;
const SCOPES: { scope: SkillInfo["scope"]; title: keyof typeof M.zh }[] = [
	{ scope: "builtin", title: "scopeBuiltin" },
	{ scope: "bambao", title: "scopePrometheus" },
	{ scope: "user", title: "scopeUser" },
	{ scope: "project", title: "scopeProject" },
];
const keyOf = (s: SkillInfo) => `${s.scope}:${s.name}`;

export function SkillsView() {
	const t = useT(M);
	const [skills, setSkills] = useState<SkillInfo[]>([]);
	const [selected, setSelected] = useState<string | null>(null);
	const isMobile = useIsMobile();
	const [detailOpen, setDetailOpen] = useState(false);
	const [creating, setCreating] = useState(false);
	const [tab, setTab] = useState<"mine" | "discover" | "trash">("mine");
	const market = tab === "discover";
	const [importing, setImporting] = useState(false);
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState<"all" | "on" | "off" | "manual" | "update">("all");
	const [updates, setUpdates] = useState<Set<string>>(new Set());
	const [checking, setChecking] = useState(false);
	const zipInput = useRef<HTMLInputElement>(null);

	const load = async () => {
		const list = await pluginCall<SkillInfo[]>("skills", "list");
		if (!list) return;
		setSkills(list);
		setSelected((s) => (s && list.some((x) => keyOf(x) === s) ? s : list[0] ? keyOf(list[0]) : null));
	};
	useEffect(() => {
		void load();
	}, []);

	const current = skills.find((s) => keyOf(s) === selected);

	const q = query.trim().toLowerCase();
	const shown = skills.filter((s) => {
		if (q && !`${s.name} ${s.title ?? ""} ${s.description}`.toLowerCase().includes(q)) return false;
		if (filter === "on") return s.enabled;
		if (filter === "off") return !s.enabled;
		if (filter === "manual") return !s.modelInvocation;
		if (filter === "update") return updates.has(s.name);
		return true;
	});
	const count = (f: typeof filter) => skills.filter((s) => (f === "on" ? s.enabled : f === "off" ? !s.enabled : f === "manual" ? !s.modelInvocation : f === "update" ? updates.has(s.name) : true)).length;

	const checkAll = async () => {
		setChecking(true);
		try {
			const res = await pluginCall<{ name: string; hasUpdate: boolean }[]>("skills", "checkUpdates");
			if (!res) return;
			const next = new Set(res.filter((r) => r.hasUpdate).map((r) => r.name));
			setUpdates(next);
			toast(next.size ? t("updatesFound", { n: next.size }) : t("noUpdates"));
			await load();
		} finally {
			setChecking(false);
		}
	};

	const importZip = async (file: File) => {
		if (!/\.zip$/i.test(file.name)) return toast(t("zipOnly"), "error");
		if (file.size > MAX_ZIP_BYTES) return toast(t("zipTooBig"), "error");
		setImporting(true);
		try {
			const data = await fileToBase64(file);
			const res = await pluginCall<SkillImportResult>("skills", "importZip", { fileName: file.name, data });
			if (!res) return;
			for (const s of res.skipped) toast(t("skippedOne", { name: s.name, reason: s.reason }), "error");
			if (res.installed.length) {
				toast(t("imported", { name: res.installed.join(", ") }));
				await load();
				setSelected(`bambao:${res.installed[0]}`);
				setTab("mine");
				setCreating(false);
			}
		} finally {
			setImporting(false);
		}
	};

	const detail = current ? (
		current.editable && current.scope === "bambao" ? (
			<SkillEditor key={keyOf(current)} skill={current} hasUpdate={updates.has(current.name)} onChanged={load} />
		) : (
			<ReadOnlySkill skill={current} onChanged={load} />
		)
	) : null;

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-y-auto @3xl:overflow-hidden">
			<PageHeader
				title={t("title")}
				subtitle={t("subtitle")}
				note={<SkillsParity />}
				actions={
					<>
						<input
							ref={zipInput}
							type="file"
							accept=".zip,application/zip"
							hidden
							onChange={(e) => {
								const file = e.target.files?.[0];
								e.target.value = "";
								if (file) void importZip(file);
							}}
						/>
						<Button variant="outline" className="flex-1 whitespace-nowrap @3xl:flex-none" disabled={importing} onClick={() => zipInput.current?.click()}>
							<FileArchive className="size-4" /> {importing ? t("importBusy") : t("importZip")}
						</Button>
						<Button
							variant="outline"
							className="flex-1 whitespace-nowrap @3xl:flex-none"
							onClick={() => {
								setTab("discover");
								setCreating(false);
							}}
						>
							<Store className="size-4" /> {t("market")}
						</Button>
						<Button
							variant="primary"
							className="flex-1 whitespace-nowrap @3xl:flex-none"
							onClick={() => {
								setCreating(true);
								setTab("mine");
							}}
						>
							<Plus className="size-4" /> {t("newSkill")}
						</Button>
					</>
				}
			/>
			<div className="flex shrink-0 flex-col @3xl:min-h-0 @3xl:flex-1 @3xl:flex-row">
				<div className="max-h-72 w-full shrink-0 space-y-4 overflow-y-auto border-b hairline p-3 @3xl:max-h-none @3xl:w-80 @3xl:border-r @3xl:border-b-0">
					<div className="flex gap-1 border-b hairline pb-2">
						{(["mine", "discover", "trash"] as const).map((k) => (
							<button
								key={k}
								type="button"
								onClick={() => {
									setTab(k);
									setCreating(false);
								}}
								className={clsx("rounded-md px-2.5 py-1 text-sm transition-colors", tab === k ? "bg-ink-800 text-ink-100" : "text-ink-400 hover:text-ink-200")}
							>
								{t(k === "mine" ? "tabMine" : k === "discover" ? "tabDiscover" : "tabTrash")}
							</button>
						))}
					</div>
				{tab === "mine" && (
					<>
					<div className="flex items-center gap-1.5">
						<div className="relative min-w-0 flex-1">
							<Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-500" />
							<Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("searchPlaceholder")} className="h-8 pl-8 text-sm" />
						</div>
						<button type="button" title={t("checkAll")} aria-label={t("checkAll")} disabled={checking} onClick={() => void checkAll()} className="grid size-8 shrink-0 place-items-center rounded-lg border hairline text-ink-400 hover:text-ink-100 disabled:opacity-50">
							{checking ? <LoaderCircle className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
						</button>
					</div>
					<div className="flex flex-wrap gap-1.5">
						{(["all", "on", "off", "manual", "update"] as const).map((f) => (
							<button
								key={f}
								type="button"
								onClick={() => setFilter(f)}
								className={clsx("rounded-full border px-2.5 py-0.5 text-xs transition-colors", filter === f ? "border-ember-500/50 bg-ember-500/14 text-ember-200" : "hairline text-ink-400 hover:text-ink-200")}
							>
								{t(f === "all" ? "fAll" : f === "on" ? "fOn" : f === "off" ? "fOff" : f === "manual" ? "fManual" : "fUpdate")} {count(f)}
							</button>
						))}
					</div>
					{SCOPES.map(({ scope, title }) => {
						const items = shown.filter((s) => s.scope === scope);
						if (items.length === 0) return null;
						const alwaysOn = items.filter((s) => s.enabled && s.modelInvocation).reduce((n, s) => n + (s.descTokens ?? 0), 0);
						return (
							<div key={scope} className="space-y-1">
								<div className="flex items-baseline px-3 pt-1 pb-1 text-xs font-medium tracking-wide text-ink-500">
									{t(title)}
									<span className="ml-auto font-mono font-normal">{t("groupTokens", { n: alwaysOn })}</span>
								</div>
								{items.map((s) => (
									<button
										key={keyOf(s)}
										type="button"
										onClick={() => {
											setSelected(keyOf(s));
											setDetailOpen(true);
											setCreating(false);
											setTab("mine");
										}}
										className={clsx("w-full rounded-lg px-3 py-2.5 text-left transition-colors", keyOf(s) === selected && !creating && !market ? "bg-ink-850" : "hover:bg-ink-900")}
									>
										<div className={clsx("truncate font-mono text-sm", s.enabled ? "text-ink-100" : "text-ink-500")}>{s.name}</div>
									{s.title && <div className={clsx("truncate text-sm", s.enabled ? "text-ink-200" : "text-ink-500")}>{s.title}</div>}
										{s.description && <div className="mt-0.5 line-clamp-2 text-xs text-ink-500">{s.description}</div>}
										{(!s.enabled || !s.modelInvocation) && (
											<div className="mt-1.5 flex flex-wrap gap-1">
												{!s.enabled && <Badge tone="rose">{t("disabled")}</Badge>}
												{!s.modelInvocation && <Badge>{t("manualOnly")}</Badge>}
											</div>
										)}
										{(updates.has(s.name) || s.modified || s.descTokens !== undefined) && (
											<div className="mt-1 flex items-center gap-1.5">
												{updates.has(s.name) && <Badge tone="ember">{t("updateTag")}</Badge>}
												{s.modified && <Badge>{t("modifiedTag")}</Badge>}
												{s.descTokens !== undefined && <span className="ml-auto font-mono text-[10.5px] text-ink-500">≈ {s.descTokens}</span>}
											</div>
										)}
									</button>
								))}
							</div>
						);
					})}
					{shown.length === 0 && <p className="px-3 py-4 text-sm text-ink-500">{t("noSkills")}</p>}
					</>
				)}
				</div>
				<div className={clsx("flex-1 @3xl:min-h-0 @3xl:overflow-y-auto", current && !creating && !market && tab !== "trash" && isMobile ? "hidden" : "min-h-[60vh]")}>
					{tab === "trash" ? (
						<TrashPanel onChanged={load} />
					) : market ? (
						<div className="mx-auto max-w-4xl space-y-4 p-4 @3xl:p-6">
							<DiscoverTabs market={<SkillMarket onClose={() => setTab("mine")} onInstalled={load} />} onInstalled={load} />
						</div>
					) : creating ? (
						<CreateSkill
							onDone={async (name) => {
								setCreating(false);
								await load();
								if (name) setSelected(`bambao:${name}`);
							}}
						/>
					) : current && !isMobile ? (
						detail
					) : (
						<Empty icon={<Sparkles className="size-5" />} title={t("emptyTitle")}>
							{t("emptyBody")}
						</Empty>
					)}
				</div>
			</div>
			{isMobile && detailOpen && detail && !creating && !market && tab !== "trash" && <Modal floatingClose onClose={() => setDetailOpen(false)}><div className="min-h-0 flex-1 overflow-y-auto">{detail}</div></Modal>}
		</div>
	);
}

function ReadOnlySkill({ skill, onChanged }: { skill: SkillInfo; onChanged: () => Promise<void> }) {
	const t = useT(M);
	const [busy, setBusy] = useState(false);
	const builtin = skill.scope === "builtin";
	const toggle = async () => {
		setBusy(true);
		const res = await pluginCall<null>("skills", "toggle", { name: skill.name, enabled: !skill.enabled });
		setBusy(false);
		if (res === undefined) return;
		toast(skill.enabled ? t("disabledToast", { name: skill.name }) : t("enabledToast", { name: skill.name }));
		await onChanged();
	};
	return (
		<div className="mx-auto max-w-2xl animate-rise space-y-5 p-4 @3xl:p-8">
			<div className="flex flex-wrap items-center gap-2">
				<h2 className="font-mono text-lg font-semibold">{skill.name}</h2>
				{skill.title && <span className="text-base text-ink-300">{skill.title}</span>}
				<Badge tone="sky">{skill.scope === "builtin" ? t("builtin") : skill.scope === "user" ? t("user") : t("project")}</Badge>
				{!skill.enabled && <Badge tone="rose">{t("disabled")}</Badge>}
				{!skill.modelInvocation && <Badge>{t("manualOnly")}</Badge>}
				{builtin && (
					<Button variant="outline" className="ml-auto" disabled={busy} onClick={() => void toggle()}>
						<Power className="size-4" /> {skill.enabled ? t("disable") : t("enable")}
					</Button>
				)}
			</div>
			<p className="text-sm whitespace-pre-wrap text-ink-300">{skill.description || t("noDescription")}</p>
			<TokenPanel skill={skill} />
			<Field label={t("path")}>
				<div className="rounded-lg border hairline bg-ink-900/60 px-3 py-2 font-mono text-xs break-all text-ink-400">{skill.path}</div>
			</Field>
			<p className="text-xs text-ink-500">{t(builtin ? "builtinHint" : "readOnlyHint")}</p>
		</div>
	);
}

function SkillEditor({ skill, hasUpdate, onChanged }: { skill: SkillInfo; hasUpdate: boolean; onChanged: () => Promise<void> }) {
	const t = useT(M);
	const [content, setContent] = useState<string | null>(null);
	const [saved, setSaved] = useState("");
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		void pluginCall<SkillDocument>("skills", "get", { name: skill.name }).then((doc) => {
			if (!doc) return;
			setContent(doc.content);
			setSaved(doc.content);
		});
	}, [skill.name]);

	const run = async (method: string, params: Record<string, unknown>, msg: string) => {
		setBusy(true);
		const res = await pluginCall<null>("skills", method, params);
		setBusy(false);
		if (res === undefined) return false;
		toast(msg);
		await onChanged();
		return true;
	};

	const save = async () => {
		if (content === null) return;
		if (await run("save", { name: skill.name, content }, t("saved", { name: skill.name }))) setSaved(content);
	};

	const remove = async () => {
		if (!(await confirmDialog(t("confirmDelete", { name: skill.name })))) return;
		await run("delete", { name: skill.name }, t("deleted", { name: skill.name }));
	};

	return (
		<div className="mx-auto max-w-4xl animate-rise space-y-4 p-4 @3xl:p-6">
			<div className="flex flex-wrap items-center gap-2">
				<h2 className="font-mono text-lg font-semibold">{skill.name}</h2>
				{skill.title && <span className="text-base text-ink-300">{skill.title}</span>}
				{!skill.enabled && <Badge tone="rose">{t("disabled")}</Badge>}
				{!skill.modelInvocation && <Badge>{t("manualOnly")}</Badge>}
				<span className="ml-auto truncate font-mono text-xs text-ink-500" title={skill.path}>
					{skill.path}
				</span>
			</div>
			<TokenPanel skill={skill} />
			<OriginPanel skill={skill} hasUpdate={hasUpdate} onChanged={onChanged} />
			<Textarea
				value={content ?? ""}
				disabled={content === null}
				onChange={(e) => setContent(e.target.value)}
				spellCheck={false}
				className="min-h-[60vh] font-mono text-sm leading-relaxed"
				placeholder={t("loading")}
			/>
			<div className="flex items-center gap-2">
				<Button variant="danger" disabled={busy} onClick={() => void remove()}>
					<Trash2 className="size-4" /> {t("delete")}
				</Button>
				<CopyBodyButton content={() => content} />
				<div className="flex-1" />
				<Button
					variant="outline"
					disabled={busy}
					onClick={() => void run("toggle", { name: skill.name, enabled: !skill.enabled }, skill.enabled ? t("disabledToast", { name: skill.name }) : t("enabledToast", { name: skill.name }))}
				>
					<Power className="size-4" /> {skill.enabled ? t("disable") : t("enable")}
				</Button>
				<Button variant="primary" disabled={busy || content === null || content === saved} onClick={() => void save()}>
					<Save className="size-4" /> {t("save")}
				</Button>
			</div>
		</div>
	);
}

function CreateSkill({ onDone }: { onDone: (name?: string) => Promise<void> }) {
	const t = useT(M);
	const [form, setForm] = useState({ name: "", description: "", body: "", modelInvocation: true });
	const [busy, setBusy] = useState(false);
	const nameOk = NAME_RE.test(form.name);

	const submit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!nameOk || !form.description.trim()) return;
		setBusy(true);
		const res = await pluginCall<null>("skills", "create", {
			name: form.name,
			description: form.description.trim(),
			body: form.body || undefined,
			modelInvocation: form.modelInvocation,
		});
		setBusy(false);
		if (res === undefined) return;
		toast(t("created", { name: form.name }));
		await onDone(form.name);
	};

	return (
		<form onSubmit={submit} className="mx-auto max-w-2xl animate-rise space-y-5 p-4 @3xl:p-8">
			<h2 className="font-display text-lg font-semibold">{t("newSkill")}</h2>
			<Field label={t("name")} hint={form.name && !nameOk ? <span className="text-rose-400">{t("nameInvalid")}</span> : t("nameHint")}>
				<Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="pdf-tools" className="font-mono" />
			</Field>
			<Field label={t("description")} hint={t("descriptionHint")}>
				<Textarea required rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder={t("descriptionPlaceholder")} />
			</Field>
			<Field label={t("body")}>
				<Textarea rows={12} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} placeholder={t("bodyPlaceholder")} className="font-mono text-sm" />
			</Field>
			<label className="flex items-center gap-2 text-sm text-ink-300">
				<input type="checkbox" checked={form.modelInvocation} onChange={(e) => setForm({ ...form, modelInvocation: e.target.checked })} className="accent-ember-500" />
				{t("allowModel")}
			</label>
			<div className="flex justify-end gap-2">
				<Button variant="outline" onClick={() => void onDone()}>
					{t("cancel")}
				</Button>
				<Button type="submit" variant="primary" disabled={busy || !nameOk || !form.description.trim()}>
					{t("create")}
				</Button>
			</div>
		</form>
	);
}
