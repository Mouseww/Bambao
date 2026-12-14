import clsx from "clsx";
import { Copy, Download, FolderInput, History, LoaderCircle, RefreshCw, RotateCcw, Search, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { SkillExternal, SkillImportResult, SkillInfo, SkillPublicHit, SkillRepo, SkillTrashItem, SkillUpdatePreview } from "@bambao/protocol";
import { confirmDialog } from "../lib/dialogs.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { pluginCall, toast } from "../lib/store.ts";
import { Badge, Button, Empty, Input, Modal } from "./ui.tsx";

const M = defineMessages({
	zh: {
		tokens: "占用上下文（近似）",
		descPart: "描述 {n} tokens",
		descHint: "常驻，每次对话都带上",
		bodyPart: "正文 约 {n} tokens",
		bodyHint: "相关时才读取",
		origin: "来源",
		installedAt: "安装于 {date}",
		checkedAt: "上次检查 {date}",
		modified: "本地有修改",
		hasUpdate: "有更新",
		checkUpdate: "查看更新",
		checking: "检查中…",
		upToDate: "已是最新",
		restorePrev: "恢复上一版",
		restored: "已恢复上一版",
		restoreConfirm: "用上一版覆盖当前内容？当前内容会先备份，之后还能换回来。",
		copyBody: "复制正文",
		copied: "已复制",
		updateTitle: "更新 {name}",
		updateHint: "更新前会自动备份当前版本，之后可以「恢复上一版」。",
		noChanges: "没有变化",
		added: "新增",
		removed: "删除",
		changed: "修改",
		localEdit: "本地改过",
		conflict: "你改过其中的文件，更新会覆盖它们。可以选择保留你的修改，只更新没改过的文件。",
		cancel: "取消",
		keepLocal: "保留本地修改",
		apply: "备份并更新",
		updated: "已更新 {name}",
		trashHint: "删除的技能先放在这里，{days} 天后自动清理。",
		trashEmpty: "回收站是空的",
		deletedAt: "删除于 {date}",
		restore: "恢复",
		purge: "永久删除",
		purgeConfirm: "永久删除「{name}」？无法再恢复。",
		restoredFromTrash: "已恢复 {name}",
		publicTitle: "skills.sh 公共目录",
		publicPlaceholder: "搜索公共技能，如 pdf、review",
		publicInstalls: "{n} 次安装",
		install: "安装",
		installedTag: "已安装",
		publicFailed: "搜索失败：{message}",
		installedToast: "已安装 {name}",
		skipped: "未安装 {name}：{reason}",
		reposTitle: "订阅 GitHub 仓库",
		repoPlaceholder: "owner/repo 或仓库地址",
		repoAdd: "订阅",
		repoAdded: "已订阅 {id}，找到 {n} 个技能",
		repoRemove: "取消订阅",
		externalTitle: "本机其他 Agent 的技能",
		externalHint: "只读。可以复制一份到 Bambao 技能库，原文件不会被改动。",
		externalCopy: "复制到技能库",
		externalNone: "没有发现其他 Agent 的技能目录",
		tabMarket: "市场",
		tabPublic: "skills.sh 搜索",
		tabRepos: "订阅仓库",
		tabExternal: "本机其他 Agent",
	},
	en: {
		tokens: "Context cost (approx.)",
		descPart: "Description {n} tokens",
		descHint: "always in the prompt",
		bodyPart: "Body ~{n} tokens",
		bodyHint: "read only when relevant",
		origin: "Source",
		installedAt: "Installed {date}",
		checkedAt: "Last checked {date}",
		modified: "Edited locally",
		hasUpdate: "Update available",
		checkUpdate: "View update",
		checking: "Checking…",
		upToDate: "Up to date",
		restorePrev: "Restore previous",
		restored: "Restored the previous version",
		restoreConfirm: "Replace the current content with the previous version? The current one is backed up first, so you can switch back.",
		copyBody: "Copy body",
		copied: "Copied",
		updateTitle: "Update {name}",
		updateHint: "The current version is backed up first; you can \"Restore previous\" afterwards.",
		noChanges: "No changes",
		added: "Added",
		removed: "Removed",
		changed: "Changed",
		localEdit: "edited locally",
		conflict: "You edited some of these files and the update would overwrite them. You can keep your edits and update only the untouched files.",
		cancel: "Cancel",
		keepLocal: "Keep my edits",
		apply: "Back up and update",
		updated: "Updated {name}",
		trashHint: "Deleted skills wait here and are cleared after {days} days.",
		trashEmpty: "The trash is empty",
		deletedAt: "Deleted {date}",
		restore: "Restore",
		purge: "Delete forever",
		purgeConfirm: "Delete \"{name}\" forever? It cannot be restored.",
		restoredFromTrash: "Restored {name}",
		publicTitle: "skills.sh public directory",
		publicPlaceholder: "Search public skills, e.g. pdf, review",
		publicInstalls: "{n} installs",
		install: "Install",
		installedTag: "Installed",
		publicFailed: "Search failed: {message}",
		installedToast: "Installed {name}",
		skipped: "Not installed {name}: {reason}",
		reposTitle: "Subscribe to a GitHub repository",
		repoPlaceholder: "owner/repo or repository URL",
		repoAdd: "Subscribe",
		repoAdded: "Subscribed to {id}, found {n} skills",
		repoRemove: "Unsubscribe",
		externalTitle: "Skills of other agents on this machine",
		externalHint: "Read only. Copy one into the Bambao library; the original files are not touched.",
		externalCopy: "Copy to library",
		externalNone: "No other agent skill folders found",
		tabMarket: "Market",
		tabPublic: "skills.sh search",
		tabRepos: "Subscriptions",
		tabExternal: "Other agents",
	},
});

const day = (ms: number) => new Date(ms).toLocaleDateString();
export const TRASH_DAYS = 30;

/** Description + body token cost of one skill, as two figures and a bar. */
export function TokenPanel({ skill }: { skill: SkillInfo }) {
	const t = useT(M);
	const d = skill.descTokens ?? 0;
	const b = skill.bodyTokens ?? 0;
	const total = Math.max(d + b, 1);
	return (
		<div className="rounded-xl border hairline bg-ink-900/60 p-3.5">
			<div className="mb-2 text-xs font-medium text-ink-300">{t("tokens")}</div>
			<div className="flex h-2 overflow-hidden rounded-full bg-ink-800">
				<i className="block bg-ember-400" style={{ width: `${Math.max((d / total) * 100, 3)}%` }} />
				<i className="block bg-ink-600" style={{ width: `${(b / total) * 100}%` }} />
			</div>
			<div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-400">
				<span>
					<span className="text-ember-300">● {t("descPart", { n: d })}</span> · {t("descHint")}
				</span>
				<span>
					● {t("bodyPart", { n: b })} · {t("bodyHint")}
				</span>
			</div>
		</div>
	);
}

/** Copy a skill's body (the part after the frontmatter) to the clipboard. */
export function CopyBodyButton({ content }: { content: () => string | null }) {
	const t = useT(M);
	return (
		<Button
			variant="outline"
			onClick={() => {
				const text = content();
				if (text === null) return;
				void navigator.clipboard.writeText(text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim()).then(() => toast(t("copied")));
			}}
		>
			<Copy className="size-4" /> {t("copyBody")}
		</Button>
	);
}

/** Where an installed skill came from, whether it was edited, and the update / restore actions. */
export function OriginPanel({ skill, hasUpdate, onChanged }: { skill: SkillInfo; hasUpdate: boolean; onChanged: () => Promise<void> }) {
	const t = useT(M);
	const [preview, setPreview] = useState<SkillUpdatePreview | null>(null);
	const [busy, setBusy] = useState(false);
	const o = skill.origin;
	if (!o && !skill.hasBackup) return null;

	const check = async () => {
		setBusy(true);
		const p = await pluginCall<SkillUpdatePreview>("skills", "updatePreview", { name: skill.name });
		setBusy(false);
		if (!p) return;
		if (!p.hasUpdate) return toast(t("upToDate"));
		setPreview(p);
	};
	const restore = async () => {
		if (!(await confirmDialog(t("restoreConfirm")))) return;
		const r = await pluginCall<{ remaining: number }>("skills", "restorePrevious", { name: skill.name });
		if (!r) return;
		toast(t("restored"));
		await onChanged();
	};

	return (
		<div className="flex flex-wrap items-center gap-2 rounded-xl border hairline bg-ink-900/60 p-3.5 text-xs text-ink-400">
			{o && (
				<>
					<span className="font-mono text-ink-200">github.com/{o.repo}</span>
					<span className="font-mono">{o.path}</span>
					<span>{t("installedAt", { date: day(o.installedAt) })}</span>
					{o.checkedAt && <span>{t("checkedAt", { date: day(o.checkedAt) })}</span>}
					{skill.modified && <Badge tone="ember">{t("modified")}</Badge>}
					{hasUpdate && <Badge tone="ember">{t("hasUpdate")}</Badge>}
				</>
			)}
			<span className="ml-auto flex gap-2">
				{skill.hasBackup && (
					<Button variant="outline" onClick={() => void restore()}>
						<History className="size-4" /> {t("restorePrev")}
					</Button>
				)}
				{o && (
					<Button variant={hasUpdate ? "primary" : "outline"} disabled={busy} onClick={() => void check()}>
						{busy ? <LoaderCircle className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} {busy ? t("checking") : t("checkUpdate")}
					</Button>
				)}
			</span>
			{preview && (
				<UpdateModal
					preview={preview}
					onClose={() => setPreview(null)}
					onDone={async () => {
						setPreview(null);
						await onChanged();
					}}
				/>
			)}
		</div>
	);
}

function UpdateModal({ preview, onClose, onDone }: { preview: SkillUpdatePreview; onClose: () => void; onDone: () => Promise<void> }) {
	const t = useT(M);
	const [busy, setBusy] = useState(false);
	const apply = async (keepLocal: boolean) => {
		setBusy(true);
		const r = await pluginCall<null>("skills", "updateApply", { name: preview.name, keepLocal });
		setBusy(false);
		if (r === undefined) return;
		toast(t("updated", { name: preview.name }));
		await onDone();
	};
	const kind = { added: t("added"), removed: t("removed"), changed: t("changed") };
	return (
		<Modal onClose={onClose}>
			<div className="max-h-[80vh] w-[min(42rem,92vw)] space-y-3 overflow-y-auto p-5">
				<h3 className="text-base font-semibold">{t("updateTitle", { name: preview.name })}</h3>
				<p className="text-xs text-ink-500">{t("updateHint")}</p>
				{preview.changes.length === 0 && <p className="text-sm text-ink-400">{t("noChanges")}</p>}
				{preview.changes.map((c) => (
					<div key={c.path} className="rounded-lg border hairline bg-ink-900/60">
						<div className="flex items-center gap-2 px-3 py-2 text-xs">
							<Badge tone={c.kind === "removed" ? "rose" : c.kind === "added" ? "moss" : "ember"}>{kind[c.kind]}</Badge>
							<span className="font-mono text-ink-200">{c.path}</span>
							{c.localEdit && <span className="ml-auto text-amber-300">{t("localEdit")}</span>}
						</div>
						{c.diff && (
							<pre className="max-h-56 overflow-auto border-t hairline px-3 py-2 font-mono text-xs leading-relaxed">
								{c.diff.map((l, i) => (
									<div key={i} className={clsx(l.kind === "add" && "bg-moss-400/10 text-moss-400", l.kind === "del" && "bg-rose-400/10 text-rose-400", l.kind === "same" && "text-ink-500")}>
										{l.kind === "add" ? "+ " : l.kind === "del" ? "- " : "  "}
										{l.text}
									</div>
								))}
							</pre>
						)}
					</div>
				))}
				{preview.conflicts && <p className="rounded-lg border border-amber-300/40 bg-amber-300/10 p-3 text-xs text-amber-200">{t("conflict")}</p>}
				<div className="flex justify-end gap-2">
					<Button variant="outline" disabled={busy} onClick={onClose}>
						{t("cancel")}
					</Button>
					{preview.conflicts && (
						<Button variant="outline" disabled={busy} onClick={() => void apply(true)}>
							{t("keepLocal")}
						</Button>
					)}
					<Button variant="primary" disabled={busy} onClick={() => void apply(false)}>
						{t("apply")}
					</Button>
				</div>
			</div>
		</Modal>
	);
}

export function TrashPanel({ onChanged }: { onChanged: () => Promise<void> }) {
	const t = useT(M);
	const [items, setItems] = useState<SkillTrashItem[] | null>(null);
	const load = async () => setItems((await pluginCall<SkillTrashItem[]>("skills", "trashList")) ?? []);
	useEffect(() => {
		void load();
	}, []);
	return (
		<div className="mx-auto max-w-2xl animate-rise space-y-3 p-4 @3xl:p-8">
			<p className="text-xs text-ink-500">{t("trashHint", { days: TRASH_DAYS })}</p>
			{items?.length === 0 && <Empty icon={<Trash2 className="size-5" />} title={t("trashEmpty")}>{""}</Empty>}
			{items?.map((i) => (
				<div key={i.id} className="flex items-center gap-3 rounded-xl border hairline bg-ink-900/60 p-3.5">
					<div className="min-w-0 flex-1">
						<div className="truncate font-mono text-sm text-ink-100">{i.name}</div>
						<div className="truncate text-xs text-ink-500">{t("deletedAt", { date: day(i.deletedAt) })}</div>
					</div>
					<Button
						variant="outline"
						onClick={async () => {
							const r = await pluginCall<{ name: string }>("skills", "trashRestore", { id: i.id });
							if (!r) return;
							toast(t("restoredFromTrash", { name: r.name }));
							await load();
							await onChanged();
						}}
					>
						<RotateCcw className="size-4" /> {t("restore")}
					</Button>
					<Button
						variant="danger"
						onClick={async () => {
							if (!(await confirmDialog(t("purgeConfirm", { name: i.name })))) return;
							await pluginCall("skills", "trashPurge", { id: i.id });
							await load();
							await onChanged();
						}}
					>
						{t("purge")}
					</Button>
				</div>
			))}
		</div>
	);
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
	return (
		<section className="space-y-2.5 rounded-xl border hairline bg-ink-900/40 p-4">
			<div>
				<h3 className="text-sm font-medium text-ink-100">{title}</h3>
				{hint && <p className="text-xs text-ink-500">{hint}</p>}
			</div>
			{children}
		</section>
	);
}

type DiscoverTab = "market" | "public" | "repos" | "external";

/** The discover page: the market list plus skills.sh search, repository subscriptions and other agents' folders, one tab each. */
export function DiscoverTabs({ market, onInstalled }: { market: React.ReactNode; onInstalled: () => Promise<void> }) {
	const t = useT(M);
	const [sub, setSub] = useState<DiscoverTab>("market");
	const [q, setQ] = useState("");
	const [hits, setHits] = useState<SkillPublicHit[] | null>(null);
	const [searching, setSearching] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const [repo, setRepo] = useState("");
	const [repos, setRepos] = useState<SkillRepo[]>([]);
	const [external, setExternal] = useState<SkillExternal[]>([]);

	const loadRepos = async () => setRepos((await pluginCall<SkillRepo[]>("skills", "repoList")) ?? []);
	useEffect(() => {
		void loadRepos();
		void pluginCall<SkillExternal[]>("skills", "externalList").then((l) => setExternal(l ?? []));
	}, []);

	const report = async (res: SkillImportResult | undefined, name: string) => {
		if (!res) return;
		for (const s of res.skipped) toast(t("skipped", { name: s.name, reason: s.reason }), "error");
		if (res.installed.length) {
			toast(t("installedToast", { name: res.installed.join(", ") }));
			await onInstalled();
		}
		void name;
	};

	const search = async (e: React.FormEvent) => {
		e.preventDefault();
		if (q.trim().length < 2) return;
		setSearching(true);
		try {
			setHits((await pluginCall<SkillPublicHit[]>("skills", "searchPublic", { query: q })) ?? []);
		} finally {
			setSearching(false);
		}
	};

	return (
		<div className="space-y-3">
			<div role="tablist" className="flex gap-0.5 overflow-x-auto border-b hairline">
				{(
					[
						["market", t("tabMarket"), null],
						["public", t("tabPublic"), null],
						["repos", t("tabRepos"), null],
						["external", t("tabExternal"), external.length || null],
					] as const
				).map(([k, label, n]) => (
					<button
						key={k}
						type="button"
						role="tab"
						aria-selected={sub === k}
						onClick={() => setSub(k)}
						className={clsx("-mb-px shrink-0 border-b-2 px-3.5 py-2 text-sm transition-colors", sub === k ? "border-ember-500 text-ink-100" : "border-transparent text-ink-400 hover:text-ink-200")}
					>
						{label}
						{n !== null && <span className="ml-1 text-xs text-ink-500">{n}</span>}
					</button>
				))}
			</div>

			{/* Kept mounted while another tab is open, so coming back does not reload the market. */}
			<div className={clsx(sub !== "market" && "hidden")}>{market}</div>

			{sub === "public" && <Section title={t("publicTitle")}>
				<form onSubmit={search} className="flex gap-2">
					<div className="relative flex-1">
						<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-500" />
						<Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("publicPlaceholder")} className="pl-9" />
					</div>
					<Button type="submit" variant="outline" disabled={searching || q.trim().length < 2}>
						{searching ? <LoaderCircle className="size-4 animate-spin" /> : <Search className="size-4" />}
					</Button>
				</form>
				{hits?.map((h) => (
					<div key={`${h.source}/${h.skillId}`} className="flex items-center gap-3 rounded-lg px-1 py-1.5">
						<div className="min-w-0 flex-1">
							<div className="truncate font-mono text-sm text-ink-100">{h.name}</div>
							<div className="truncate text-xs text-ink-500">
								{h.source} · {t("publicInstalls", { n: h.installs.toLocaleString() })}
							</div>
						</div>
						{h.installed ? (
							<Badge tone="moss">{t("installedTag")}</Badge>
						) : (
							<Button
								variant="outline"
								disabled={busy !== null}
								onClick={async () => {
									setBusy(`${h.source}/${h.skillId}`);
									try {
										const res = await pluginCall<SkillImportResult>("skills", "installPublic", { source: h.source, skillId: h.skillId });
										await report(res, h.name);
										if (res?.installed.length) setHits((cur) => cur?.map((x) => (x === h ? { ...x, installed: true } : x)) ?? null);
									} finally {
										setBusy(null);
									}
								}}
							>
								{busy === `${h.source}/${h.skillId}` ? <LoaderCircle className="size-4 animate-spin" /> : <Download className="size-4" />} {t("install")}
							</Button>
						)}
					</div>
				))}
			</Section>}

			{sub === "repos" && <Section title={t("reposTitle")}>
				<form
					className="flex gap-2"
					onSubmit={async (e) => {
						e.preventDefault();
						if (!repo.trim()) return;
						setBusy("repo");
						try {
							const r = await pluginCall<{ id: string; count: number }>("skills", "repoAdd", { repo });
							if (!r) return;
							toast(t("repoAdded", { id: r.id, n: r.count }));
							setRepo("");
							await loadRepos();
							await onInstalled();
						} finally {
							setBusy(null);
						}
					}}
				>
					<Input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder={t("repoPlaceholder")} className="flex-1 font-mono" />
					<Button type="submit" variant="outline" disabled={busy !== null || !repo.trim()}>
						{busy === "repo" ? <LoaderCircle className="size-4 animate-spin" /> : null} {t("repoAdd")}
					</Button>
				</form>
				<div className="flex flex-wrap gap-1.5">
					{repos.filter((r) => r.custom).map((r) => (
						<span key={r.id} className="inline-flex items-center gap-1 rounded-full bg-ink-800 py-0.5 pr-1 pl-2.5 font-mono text-xs text-ink-200">
							{r.id}
							<button
								type="button"
								title={t("repoRemove")}
								aria-label={t("repoRemove")}
								className="grid size-4 place-items-center rounded-full hover:bg-ink-700"
								onClick={async () => {
									await pluginCall("skills", "repoRemove", { repo: r.id });
									await loadRepos();
									await onInstalled();
								}}
							>
								<X className="size-3" />
							</button>
						</span>
					))}
				</div>
			</Section>}

			{sub === "external" && <Section title={t("externalTitle")} hint={t("externalHint")}>
				{external.length === 0 && <p className="text-xs text-ink-500">{t("externalNone")}</p>}
				{external.map((x) => (
					<div key={x.path} className="flex items-center gap-3 rounded-lg px-1 py-1.5">
						<div className="min-w-0 flex-1">
							<div className="truncate font-mono text-sm text-ink-100">
								{x.name} <span className="font-sans text-xs text-ink-500">· {x.agent}</span>
							</div>
							<div className="truncate text-xs text-ink-500">{x.description}</div>
						</div>
						{x.installed ? (
							<Badge tone="moss">{t("installedTag")}</Badge>
						) : (
							<Button
								variant="outline"
								disabled={busy !== null}
								onClick={async () => {
									setBusy(x.path);
									try {
										const res = await pluginCall<SkillImportResult>("skills", "externalImport", { path: x.path });
										await report(res, x.name);
										if (res?.installed.length) setExternal((cur) => cur.map((y) => (y === x ? { ...y, installed: true } : y)));
									} finally {
										setBusy(null);
									}
								}}
							>
								<FolderInput className="size-4" /> {t("externalCopy")}
							</Button>
						)}
					</div>
				))}
			</Section>}
		</div>
	);
}
