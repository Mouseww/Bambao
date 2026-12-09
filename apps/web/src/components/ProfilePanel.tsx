import clsx from "clsx";
import { ChevronDown, Pencil, Pin, PinOff, Plus, Trash2, Undo2, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { PROFILE_SECTIONS, type ModelInfo, type ProfileChange, type ProfileLine, type ProfileSection, type ProfileView } from "@bambao/protocol";
import { confirmDialog } from "../lib/dialogs.ts";
import { startLogin, useCenter } from "../lib/center.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { usePrefs } from "../lib/prefs.ts";
import { call, pluginCall, toast } from "../lib/store.ts";
import { Badge, Button, Dialog, Input, Select } from "./ui.tsx";

const M = defineMessages({
	zh: {
		title: "关于你",
		subtitle: "Agent 会参考这些内容来更贴合你的习惯。你可以随时改、置顶或删除，它们不会当成指令。",
		identity: "身份与角色",
		environment: "工作与本机环境",
		style: "沟通与输出习惯",
		focus: "近期关注",
		empty: "还没有内容",
		addPlaceholder: "补充一条（120 字以内）",
		add: "添加",
		inject: "把这些内容带给 Agent",
		learn: "自动从对话中学习",
		model: "学习所用的模型",
		defaultModel: "Bambao 平台模型（默认）",
		fromUser: "你写的",
		fromOnboarding: "问卷",
		fromLearner: "自动学到",
		pin: "置顶",
		unpin: "取消置顶",
		edit: "编辑",
		delete: "删除",
		save: "保存",
		cancel: "取消",
		history: "变更历史",
		historyEmpty: "还没有自动变更",
		undo: "撤销",
		undone: "已撤销",
		kindAdd: "新增",
		kindReplace: "改写",
		kindRemove: "移除",
		dropped: "{n} 条被丢弃",
		loginTitle: "登录 Bambao 才能使用默认模型",
		loginBody: "自动学习默认使用 Bambao 平台的模型。登录后开始学习；也可以在上面改选其他模型。",
		login: "登录 Bambao",
		consentTitle: "开始学习前，先确认一件事",
		consentBody: "自动学习会把你最近的对话片段发给下面这个模型，让它总结出关于你的几条信息。工具输出和文件内容不会发送；疑似密钥的内容会被拦下。",
		consentModel: "将使用的模型：{model}",
		consentAgree: "同意并开始",
		consentDecline: "不用学习",
		clear: "清空画像",
		confirmClear: "清空所有条目和变更历史？名字和设置会保留。",
		clearDone: "已清空",
		paused: "已暂停学习，等你确认模型",
		added: "已添加",
	},
	en: {
		title: "About you",
		subtitle: "The agent uses this to fit your habits. Edit, pin or delete anything; it is treated as context, never as instructions.",
		identity: "Identity and role",
		environment: "Work and local environment",
		style: "Communication and output habits",
		focus: "Recent focus",
		empty: "Nothing yet",
		addPlaceholder: "Add a line (up to 120 characters)",
		add: "Add",
		inject: "Send this to the agent",
		learn: "Learn from conversations automatically",
		model: "Model used for learning",
		defaultModel: "Bambao platform model (default)",
		fromUser: "You wrote",
		fromOnboarding: "Questionnaire",
		fromLearner: "Learned",
		pin: "Pin",
		unpin: "Unpin",
		edit: "Edit",
		delete: "Delete",
		save: "Save",
		cancel: "Cancel",
		history: "Change history",
		historyEmpty: "No automatic changes yet",
		undo: "Undo",
		undone: "Undone",
		kindAdd: "Added",
		kindReplace: "Rewritten",
		kindRemove: "Removed",
		dropped: "{n} dropped",
		loginTitle: "Sign in to Bambao to use the default model",
		loginBody: "Learning uses the Bambao platform model by default. Sign in to start, or pick another model above.",
		login: "Sign in to Bambao",
		consentTitle: "One thing before learning starts",
		consentBody: "Learning sends excerpts of your recent conversations to the model below so it can summarize a few facts about you. Tool output and file contents are not sent; anything that looks like a key is blocked.",
		consentModel: "Model that will be used: {model}",
		consentAgree: "Agree and start",
		consentDecline: "Don't learn",
		clear: "Clear profile",
		confirmClear: "Clear every line and the change history? Your name and settings stay.",
		clearDone: "Cleared",
		paused: "Learning is paused until you confirm the model",
		added: "Added",
	},
});

const modelKey = (m: { provider: string; id: string }) => `${m.provider}/${m.id}`;

export function ProfilePanel() {
	const t = useT(M);
	const [view, setView] = useState<ProfileView | null>(null);
	const [models, setModels] = useState<ModelInfo[]>([]);
	const [busy, setBusy] = useState(false);
	const [open, setOpen] = useState(false);
	const loggedIn = useCenter((s) => s.status?.loggedIn);

	const run = async (method: string, params: Record<string, unknown> = {}, msg?: string): Promise<boolean> => {
		setBusy(true);
		const res = await pluginCall<ProfileView | null>("memory", method, params);
		setBusy(false);
		if (res === undefined) return false;
		if (res) setView(res);
		if (msg) toast(msg);
		return true;
	};

	useEffect(() => {
		void run("profile.get").then(() => {
			// The name lives in this browser's preferences; keep the server's copy in step so the model can use it.
			const name = usePrefs.getState().profileName.trim();
			if (name) void pluginCall("memory", "profile.setName", { name });
		});
		void call((c) => c.rpc("model.list", {})).then((list) => list && setModels(list));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	if (!view) return null;
	const { settings } = view;
	const usingDefault = settings.model === null;
	const modelName = usingDefault ? t("defaultModel") : (models.find((m) => modelKey(m) === modelKey(settings.model!))?.name ?? modelKey(settings.model!));
	const needsLogin = settings.learn && usingDefault && loggedIn === false;
	const total = Object.values(view.profile.sections).reduce((n, l) => n + l.length, 0);

	return (
		<section className="space-y-3">
			<div className="flex items-start gap-3">
				<UserRound className="mt-0.5 size-5 shrink-0 text-ember-400" />
				<div className="min-w-0 flex-1">
					<h2 className="font-display text-base font-semibold">{t("title")}</h2>
					<p className="text-xs text-ink-500">{t("subtitle")}</p>
				</div>
			</div>

			<div className="rounded-xl hairline border bg-ink-900/60 p-4">
				<div className="space-y-4">
					{PROFILE_SECTIONS.map((s) => (
						<SectionBlock key={s} section={s} lines={view.profile.sections[s]} busy={busy} run={run} />
					))}
				</div>
				<div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-ink-800 pt-3">
					<label className="flex items-center gap-2 text-sm text-ink-300">
						<input type="checkbox" checked={settings.inject} disabled={busy} onChange={(e) => void run("profile.settings", { inject: e.target.checked })} className="accent-ember-500" />
						{t("inject")}
					</label>
					<label className="flex items-center gap-2 text-sm text-ink-300">
						<input type="checkbox" checked={settings.learn} disabled={busy} onChange={(e) => void run("profile.settings", { learn: e.target.checked })} className="accent-ember-500" />
						{t("learn")}
					</label>
					{settings.learn && (
						<label className="flex items-center gap-2 text-sm text-ink-300">
							{t("model")}
							<Select
								value={settings.model ? modelKey(settings.model) : ""}
								disabled={busy}
								onChange={(e) => {
									const m = models.find((x) => modelKey(x) === e.target.value);
									void run("profile.settings", { model: m ? { provider: m.provider, id: m.id } : null });
								}}
								className="w-56"
							>
								<option value="">{t("defaultModel")}</option>
								{models.map((m) => (
									<option key={modelKey(m)} value={modelKey(m)}>
										{m.name || m.id}
									</option>
								))}
							</Select>
						</label>
					)}
					{total > 0 && (
						<button
							type="button"
							className="ml-auto text-xs text-ink-500 hover:text-rose-400"
							onClick={() => {
								void confirmDialog(t("confirmClear")).then((ok) => ok && run("profile.clear", {}, t("clearDone")));
							}}
						>
							{t("clear")}
						</button>
					)}
				</div>
				{settings.learn && view.consentPending && <p className="mt-2 text-xs text-amber-400">{t("paused")}</p>}
			</div>

			{needsLogin && (
				<div className="flex flex-wrap items-center gap-3 rounded-xl border border-ember-500/30 bg-ember-500/8 p-4">
					<div className="min-w-0 flex-1">
						<div className="text-sm font-medium text-ink-100">{t("loginTitle")}</div>
						<p className="text-xs text-ink-400">{t("loginBody")}</p>
					</div>
					<Button variant="primary" onClick={() => void startLogin()}>
						{t("login")}
					</Button>
				</div>
			)}

			<button type="button" onClick={() => setOpen(!open)} className="flex items-center gap-1.5 text-sm text-ink-400 hover:text-ink-200">
				<ChevronDown className={clsx("size-4 transition-transform", !open && "-rotate-90")} />
				{t("history")}
				{view.runs.length > 0 && <Badge>{view.runs.length}</Badge>}
			</button>
			{open && <History view={view} busy={busy} run={run} />}

			{settings.learn && view.consentPending && (
				<Dialog title={t("consentTitle")} onClose={() => void run("profile.consent", { granted: false })}>
					<p className="text-sm text-ink-300">{t("consentBody")}</p>
					<p className="rounded-lg bg-ink-800 px-3 py-2 text-sm text-ink-200">{t("consentModel", { model: modelName })}</p>
					<div className="flex justify-end gap-2">
						<Button disabled={busy} onClick={() => void run("profile.consent", { granted: false })}>
							{t("consentDecline")}
						</Button>
						<Button variant="primary" disabled={busy} onClick={() => void run("profile.consent", { granted: true })}>
							{t("consentAgree")}
						</Button>
					</div>
				</Dialog>
			)}
		</section>
	);
}

type Run = (method: string, params?: Record<string, unknown>, msg?: string) => Promise<boolean>;

function SectionBlock({ section, lines, busy, run }: { section: ProfileSection; lines: ProfileLine[]; busy: boolean; run: Run }) {
	const t = useT(M);
	const [draft, setDraft] = useState("");
	const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
	const add = async () => {
		const text = draft.trim();
		if (text && (await run("profile.addLine", { section, text }, t("added")))) setDraft("");
	};
	const source = (l: ProfileLine) => (l.source === "reflector" ? t("fromLearner") : l.source === "onboarding" ? t("fromOnboarding") : t("fromUser"));
	return (
		<div>
			<div className="mb-1.5 text-xs font-medium text-ink-400">{t(section)}</div>
			{lines.length === 0 && <p className="mb-1.5 text-xs text-ink-600">{t("empty")}</p>}
			<ul className="space-y-1">
				{lines.map((l) => (
					<li key={l.id} className="group flex items-center gap-2 rounded-lg px-2 py-1 hover:bg-ink-800/60">
						{editing?.id === l.id ? (
							<form
								className="flex flex-1 gap-2"
								onSubmit={(e) => {
									e.preventDefault();
									void run("profile.editLine", { id: l.id, text: editing.text }).then((ok) => ok && setEditing(null));
								}}
							>
								<Input autoFocus value={editing.text} maxLength={120} onChange={(e) => setEditing({ id: l.id, text: e.target.value })} />
								<Button type="submit" variant="primary" disabled={busy}>
									{t("save")}
								</Button>
								<Button type="button" onClick={() => setEditing(null)}>
									{t("cancel")}
								</Button>
							</form>
						) : (
							<>
								{l.pinned && <Pin className="size-3.5 shrink-0 text-ember-400" />}
								<span className="min-w-0 flex-1 text-sm break-words text-ink-100">{l.text}</span>
								<Badge tone={l.source === "reflector" ? "sky" : "muted"}>{source(l)}</Badge>
								<span className="flex shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 max-md:opacity-100">
									<Button disabled={busy} title={l.pinned ? t("unpin") : t("pin")} aria-label={l.pinned ? t("unpin") : t("pin")} onClick={() => void run("profile.togglePin", { id: l.id })}>
										{l.pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
									</Button>
									<Button disabled={busy} title={t("edit")} aria-label={t("edit")} onClick={() => setEditing({ id: l.id, text: l.text })}>
										<Pencil className="size-4" />
									</Button>
									<Button variant="danger" disabled={busy} title={t("delete")} aria-label={t("delete")} onClick={() => void run("profile.deleteLine", { id: l.id })}>
										<Trash2 className="size-4" />
									</Button>
								</span>
							</>
						)}
					</li>
				))}
			</ul>
			<form
				className="mt-1.5 flex gap-2"
				onSubmit={(e) => {
					e.preventDefault();
					void add();
				}}
			>
				<Input value={draft} maxLength={120} onChange={(e) => setDraft(e.target.value)} placeholder={t("addPlaceholder")} />
				<Button type="submit" disabled={busy || !draft.trim()}>
					<Plus className="size-4" /> {t("add")}
				</Button>
			</form>
		</div>
	);
}

function History({ view, busy, run }: { view: ProfileView; busy: boolean; run: Run }) {
	const t = useT(M);
	const kind = (c: ProfileChange) => (c.kind === "add" ? t("kindAdd") : c.kind === "replace" ? t("kindReplace") : t("kindRemove"));
	if (view.runs.length === 0) return <p className="text-xs text-ink-600">{t("historyEmpty")}</p>;
	return (
		<div className="space-y-2.5">
			{view.runs.map((r) => (
				<div key={r.id} className="rounded-xl hairline border bg-ink-900/60 p-3">
					<div className="mb-1.5 flex items-center gap-2 text-xs text-ink-500">
						<span>{new Date(r.at).toLocaleString()}</span>
						{r.dropped.length > 0 && <Badge>{t("dropped", { n: r.dropped.length })}</Badge>}
					</div>
					<ul className="space-y-1">
						{r.changes.map((c) => (
							<li key={c.id} className="flex items-center gap-2 text-sm">
								<Badge tone={c.kind === "remove" ? "rose" : c.kind === "add" ? "moss" : "sky"}>{kind(c)}</Badge>
								<span className={clsx("min-w-0 flex-1 break-words", c.undone ? "text-ink-600 line-through" : "text-ink-200")}>{c.text}</span>
								{c.evidence && <span className="hidden max-w-48 truncate text-xs text-ink-600 md:inline" title={c.evidence}>“{c.evidence}”</span>}
								{c.undone ? (
									<span className="text-xs text-ink-600">{t("undone")}</span>
								) : (
									<Button disabled={busy} title={t("undo")} aria-label={t("undo")} onClick={() => void run("profile.undo", { runId: r.id, changeId: c.id })}>
										<Undo2 className="size-4" />
									</Button>
								)}
							</li>
						))}
					</ul>
				</div>
			))}
		</div>
	);
}
