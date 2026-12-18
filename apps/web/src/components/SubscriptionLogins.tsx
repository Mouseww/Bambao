// Sign in to AI vendors with their own OAuth page (Claude Pro/Max, ChatGPT, Codex, Copilot, SuperGrok, Kimi Code...).
// The sign-in runs on the server through PI; this panel polls it and shows whatever it waits on: a page to open,
// a device code to type, or a code / address to paste back.
import { Copy, ExternalLink, KeyRound, LoaderCircle, LogOut, Plus, RefreshCw, SlidersHorizontal, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SubscriptionAccount, SubscriptionInfo, SubscriptionLoginState, SubscriptionModel, SubscriptionQuota } from "@bambao/protocol";
import { copyToClipboard } from "../lib/clipboard.ts";
import { confirmDialog } from "../lib/dialogs.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { openExternal } from "../lib/links.ts";
import { call, refreshModels, toast } from "../lib/store.ts";
import { Badge, Button, Input } from "./ui.tsx";
import { OnlyBadge } from "./ParityBadge.tsx";

const POLL_MS = 1000;
/** How often a signed-in plan's allowance is read again while the panel is open. */
const QUOTA_MS = 60_000;

const M = defineMessages({
	zh: {
		title: "订阅登录",
		hint: "用厂商自己的登录页登录你的订阅（Claude Pro/Max、ChatGPT、Copilot、SuperGrok、Kimi Code 等），登录后它的模型会直接出现在模型选择器中。凭据保存在 PI 的 auth.json，与 PI 终端的 /login 共用。",
		close: "关闭",
		empty: "没有可用 OAuth 登录的厂商（需要已安装 PI）。",
		subscription: "订阅",
		models: "{n} 模型",
		signedIn: "已登录",
		otherAuth: "已配置 API Key",
		signIn: "登录",
		signInAgain: "重新登录",
		signOut: "退出登录",
		confirmSignOut: "退出「{name}」的登录？它的模型将不再可用。",
		signedOut: "已退出 {name}",
		done: "已登录 {name}",
		failed: "登录失败：{error}",
		canceled: "已取消登录",
		cancel: "取消",
		starting: "正在打开登录页…",
		openPage: "打开登录页",
		openVerify: "打开验证页",
		copyLink: "复制链接",
		copied: "已复制",
		deviceHint: "在验证页输入下面的代码：",
		pasteHint: "如果浏览器没有自动跳回，把登录页最后显示的代码或地址粘贴到这里：",
		submit: "提交",
		manageModels: "管理模型",
		manageHint: "取消勾选的模型会从所有模型选择器中隐藏。",
		search: "搜索模型",
		showAll: "全部显示",
		hideAll: "全部隐藏",
		visibleCount: "显示 {n} / {total}",
		quota: "订阅额度",
		quotaUsed: "已用 {n}%",
		quotaReset: "{when} 后重置",
		quotaRefresh: "刷新额度",
		quotaFailed: "额度读取失败：{error}",
		claudeNote: "Anthropic 可能将第三方客户端使用 Claude 订阅视为违规，请自行评估账号风险。",
		antigravityRisk: "Google 发现 Antigravity 账号在其他 Agent 中使用时，可能会封停该账号。请使用一个丢了也不心疼的 Google 账号。继续登录？",
		accounts: "{n} 个账号",
		current: "当前",
		switchTo: "切换到这个账号",
		addAccount: "再登录一个账号",
		addHint: "当前账号会先收起来，登录成功后新账号加进列表，不自动切换。登录页如果还记着上一个账号，请先在那里退出。",
		rename: "重命名",
		remove: "移除",
		confirmRemove: "移除账号「{name}」？它的登录凭据会被删掉。",
		renamed: "已重命名",
		removed: "已移除账号「{name}」",
		switched: "已切换到「{name}」",
		quotaExhausted: "额度已用完",
	},
	en: {
		title: "Subscription sign-in",
		hint: "Sign in to your plan (Claude Pro/Max, ChatGPT, Copilot, SuperGrok, Kimi Code...) on the vendor's own page; its models then show up in the model picker. Credentials are kept in PI's auth.json, shared with /login in the PI terminal.",
		close: "Close",
		empty: "No vendor offers an OAuth sign-in here (PI must be installed).",
		subscription: "Subscription",
		models: "{n} models",
		signedIn: "Signed in",
		otherAuth: "API key set",
		signIn: "Sign in",
		signInAgain: "Sign in again",
		signOut: "Sign out",
		confirmSignOut: "Sign out of \"{name}\"? Its models will no longer be available.",
		signedOut: "Signed out of {name}",
		done: "Signed in to {name}",
		failed: "Sign-in failed: {error}",
		canceled: "Sign-in canceled",
		cancel: "Cancel",
		starting: "Opening the sign-in page…",
		openPage: "Open sign-in page",
		openVerify: "Open verification page",
		copyLink: "Copy link",
		copied: "Copied",
		deviceHint: "Enter this code on the verification page:",
		pasteHint: "If the browser does not come back by itself, paste the code or address the sign-in page ends on:",
		submit: "Submit",
		manageModels: "Manage models",
		manageHint: "Unchecked models are hidden from every model picker.",
		search: "Search models",
		showAll: "Show all",
		hideAll: "Hide all",
		visibleCount: "{n} of {total} shown",
		quota: "Plan allowance",
		quotaUsed: "{n}% used",
		quotaReset: "resets in {when}",
		quotaRefresh: "Refresh allowance",
		quotaFailed: "Could not read the allowance: {error}",
		claudeNote: "Anthropic may treat a Claude subscription used from another client as a terms violation; weigh the risk to your account.",
		antigravityRisk: "Google may suspend an Antigravity account it sees used from another agent. Use a Google account you can afford to lose. Continue?",
		accounts: "{n} accounts",
		current: "Current",
		switchTo: "Use this account",
		addAccount: "Sign in another account",
		addHint: "The current account is put away first and the new one is added to the list once signed in; it does not become current. If the sign-in page still remembers the last account, sign out there first.",
		rename: "Rename",
		remove: "Remove",
		confirmRemove: "Remove the account \"{name}\"? Its sign-in is deleted.",
		renamed: "Renamed",
		removed: "Removed \"{name}\"",
		switched: "Now using \"{name}\"",
		quotaExhausted: "Allowance spent",
	},
});

interface SubscriptionLoginsProps {
	onClose: () => void;
}

export function SubscriptionLogins({ onClose }: SubscriptionLoginsProps) {
	const t = useT(M);
	const [list, setList] = useState<SubscriptionInfo[] | null>(null);
	const [flow, setFlow] = useState<SubscriptionLoginState | null>(null);
	const [managing, setManaging] = useState<string | null>(null);
	/** Bumped after a sign-in, switch or removal, so the account lists and quota bars are read again. */
	const [accountsRev, setAccountsRev] = useState(0);
	const [quotaRev, setQuotaRev] = useState(0);

	const load = useCallback(async () => {
		const r = await call((c) => c.rpc("subscription.list", {}));
		setList(r ?? []);
	}, []);
	useEffect(() => {
		void load();
	}, [load]);

	const nameOf = (id: string) => list?.find((s) => s.id === id)?.name ?? id;

	const finished = async (s: SubscriptionLoginState) => {
		setFlow(null);
		if (s.status === "done") {
			toast(t("done", { name: nameOf(s.provider) }));
			setAccountsRev((n) => n + 1);
			await Promise.all([load(), refreshModels()]);
		} else if (s.status === "failed") toast(t("failed", { error: s.error ?? "" }));
		else toast(t("canceled"));
		// A canceled "another" sign-in must put the account in use back.
		setAccountsRev((n) => n + 1);
	};

	const start = async (provider: string, another = false) => {
		// Google may suspend an Antigravity account used from another agent (magpie asks the same before adding one).
		if (provider === "google-antigravity" && !(await confirmDialog(t("antigravityRisk")))) return;
		if (flow) await call((c) => c.rpc("subscription.cancel", { id: flow.id }));
		const s = await call((c) => c.rpc("subscription.login", another ? { provider, another } : { provider }));
		if (s) setFlow(s);
	};

	const signOut = async (s: SubscriptionInfo) => {
		if (!(await confirmDialog(t("confirmSignOut", { name: s.name })))) return;
		const ok = await call((c) => c.rpc("subscription.logout", { provider: s.id }));
		if (ok === undefined) return;
		toast(t("signedOut", { name: s.name }));
		await Promise.all([load(), refreshModels()]);
	};

	return (
		<div className="min-h-0 flex-1 overflow-y-auto">
			<div className="mx-auto max-w-2xl space-y-5 p-4 @3xl:p-6">
				<div className="flex items-start justify-between gap-4">
					<div>
						<h2 className="flex items-center gap-2 font-display text-lg font-semibold">
							{t("title")}
							<OnlyBadge feature="subscriptionLogin" />
						</h2>
						<p className="mt-1 text-sm text-ink-500">{t("hint")}</p>
					</div>
					<Button onClick={onClose}>{t("close")}</Button>
				</div>
				{list === null && <LoaderCircle className="mx-auto size-5 animate-spin text-ink-500" />}
				{list?.length === 0 && <p className="py-8 text-center text-sm text-ink-500">{t("empty")}</p>}
				<div className="space-y-2">
					{list?.map((s) => (
						<div key={s.id} className="rounded-xl border hairline bg-ink-900/60 p-3">
							<div className="flex items-center gap-3">
								<div className="min-w-0 flex-1">
									<div className="flex items-center gap-2">
										<span className={s.signedIn ? "size-2 rounded-full bg-moss-400" : "size-2 rounded-full bg-ink-600"} />
										<span className="font-display font-semibold">{s.name}</span>
										<span className="font-mono text-xs text-ink-500">{s.id}</span>
									</div>
									<div className="mt-1.5 flex flex-wrap gap-1.5">
										{s.subscription && <Badge>{t("subscription")}</Badge>}
										<Badge tone="sky">{t("models", { n: s.models })}</Badge>
										{s.signedIn && <Badge tone="moss">{t("signedIn")}</Badge>}
										{s.otherAuth && <Badge>{t("otherAuth")}</Badge>}
									</div>
								</div>
								{s.signedIn && (
									<Button variant="outline" onClick={() => void signOut(s)}>
										<LogOut className="size-4" /> {t("signOut")}
									</Button>
								)}
								{s.signedIn && (
									<Button variant="outline" onClick={() => setManaging(managing === s.id ? null : s.id)}>
										<SlidersHorizontal className="size-4" /> {t("manageModels")}
									</Button>
								)}
								<Button variant="outline" disabled={flow?.provider === s.id} onClick={() => void start(s.id)}>
									{flow?.provider === s.id ? <LoaderCircle className="size-4 animate-spin" /> : <KeyRound className="size-4" />}
									{s.signedIn ? t("signInAgain") : (s.loginLabel ?? t("signIn"))}
								</Button>
							</div>
							{s.signedIn && (
								<AccountsRow
									provider={s.id}
									revision={accountsRev}
									flow={flow?.provider === s.id ? flow : null}
									onStartAnother={() => void start(s.id, true)}
									onSwitched={() => {
										setQuotaRev((n) => n + 1);
										void refreshModels();
									}}
								/>
							)}
							{s.signedIn && <QuotaBars key={`${s.id}-${quotaRev}`} provider={s.id} />}
							{s.signedIn && managing === s.id && <ModelManager provider={s.id} />}
							{s.id === "anthropic" && flow?.provider === s.id && <p className="mt-2 text-xs text-ink-500">{t("claudeNote")}</p>}
							{flow?.provider === s.id && <LoginFlow key={flow.id} initial={flow} onFinished={(end) => void finished(end)} />}
						</div>
					))}
				</div>
			</div>
		</div>
	);
}

interface LoginFlowProps {
	initial: SubscriptionLoginState;
	onFinished: (state: SubscriptionLoginState) => void;
}

/** One running sign-in: polls the server and shows what the vendor's flow waits on. */
function LoginFlow({ initial, onFinished }: LoginFlowProps) {
	const t = useT(M);
	const [state, setState] = useState(initial);
	const [value, setValue] = useState("");
	const opened = useRef<string | undefined>(undefined);
	const done = useRef(false);
	const finish = useRef(onFinished);
	finish.current = onFinished;

	useEffect(() => {
		let stop = false;
		const tick = async () => {
			const next = await call((c) => c.rpc("subscription.status", { id: initial.id }));
			if (stop || !next) return;
			setState(next);
			if (next.status !== "waiting" && !done.current) {
				done.current = true;
				finish.current(next);
			}
		};
		const timer = setInterval(() => void tick(), POLL_MS);
		void tick();
		return () => {
			stop = true;
			clearInterval(timer);
		};
	}, [initial.id]);

	// A browser sign-in page opens by itself once; a device code waits for the user to read the code first.
	useEffect(() => {
		if (state.url && !state.deviceCode && opened.current !== state.url) {
			opened.current = state.url;
			void openExternal(state.url);
		}
	}, [state.url, state.deviceCode]);

	const answer = async (v: string) => {
		if (!state.prompt) return;
		setValue("");
		const next = await call((c) => c.rpc("subscription.answer", { id: state.id, promptId: state.prompt!.id, value: v }));
		if (next) setState(next);
	};

	const cancel = async () => {
		const next = await call((c) => c.rpc("subscription.cancel", { id: state.id }));
		if (next && !done.current) {
			done.current = true;
			finish.current(next);
		}
	};

	const copy = async (text: string) => {
		await copyToClipboard(text);
		toast(t("copied"));
	};

	const prompt = state.prompt;
	return (
		<div className="mt-3 space-y-3 rounded-lg border hairline bg-ink-950/40 p-3 text-sm">
			{!state.url && !prompt && !state.message && (
				<div className="flex items-center gap-2 text-ink-400">
					<LoaderCircle className="size-4 animate-spin" /> {t("starting")}
				</div>
			)}
			{state.deviceCode && (
				<div className="space-y-2">
					<p className="text-ink-400">{t("deviceHint")}</p>
					<div className="flex items-center gap-2">
						<span className="rounded-md bg-ink-800 px-3 py-1.5 font-mono text-lg tracking-widest">{state.deviceCode.userCode}</span>
						<Button onClick={() => void copy(state.deviceCode!.userCode)} aria-label={t("copied")}>
							<Copy className="size-4" />
						</Button>
					</div>
				</div>
			)}
			{state.url && (
				<div className="flex flex-wrap gap-2">
					<Button variant="outline" onClick={() => void openExternal(state.url!)}>
						<ExternalLink className="size-4" /> {state.deviceCode ? t("openVerify") : t("openPage")}
					</Button>
					<Button onClick={() => void copy(state.url!)}>
						<Copy className="size-4" /> {t("copyLink")}
					</Button>
				</div>
			)}
			{state.instructions && <p className="text-ink-400">{state.instructions}</p>}
			{state.message && <p className="text-ink-400">{state.message}</p>}
			{state.links?.map((l) => (
				<button key={l.url} type="button" className="block text-left text-sky-400 hover:underline" onClick={() => void openExternal(l.url)}>
					{l.label ?? l.url}
				</button>
			))}
			{prompt && prompt.kind === "select" && (
				<div className="space-y-2">
					<p>{prompt.message}</p>
					<div className="flex flex-wrap gap-2">
						{prompt.options.map((o) => (
							<Button key={o.id} variant="outline" title={o.description} onClick={() => void answer(o.id)}>
								{o.label}
							</Button>
						))}
					</div>
				</div>
			)}
			{prompt && prompt.kind !== "select" && (
				<form
					className="space-y-2"
					onSubmit={(e) => {
						e.preventDefault();
						// A plain text question may be left blank on purpose (Copilot: blank for github.com).
						if (value.trim() || prompt.kind === "text") void answer(value.trim());
					}}
				>
					<p className="text-ink-400">{prompt.kind === "code" ? t("pasteHint") : prompt.message}</p>
					<div className="flex gap-2">
						<Input
							className="flex-1 font-mono"
							type={prompt.kind === "secret" ? "password" : "text"}
							value={value}
							placeholder={prompt.placeholder ?? (prompt.kind === "code" ? prompt.message : undefined)}
							onChange={(e) => setValue(e.target.value)}
							autoFocus
						/>
						<Button type="submit" variant="primary" disabled={!value.trim() && prompt.kind !== "text"}>
							{t("submit")}
						</Button>
					</div>
				</form>
			)}
			<div className="flex justify-end">
				<Button onClick={() => void cancel()}>
					<X className="size-4" /> {t("cancel")}
				</Button>
			</div>
		</div>
	);
}

interface AccountsRowProps {
	provider: string;
	/** Bumped when a sign-in, switch or removal happened, so the list is read again. */
	revision: number;
	/** The sign-in running for this vendor, if any. */
	flow: SubscriptionLoginState | null;
	onStartAnother: () => void;
	/** Tells the parent an account is now current, so its quota bar is read again. */
	onSwitched: () => void;
}

/**
 * The sign-ins of one vendor: the current one is in use by every chat and every PI terminal. Another can be made
 * current at once, and when the current plan runs out mid-turn Bambao moves to the next one by itself.
 */
function AccountsRow({ provider, revision, flow, onStartAnother, onSwitched }: AccountsRowProps) {
	const t = useT(M);
	const [accounts, setAccounts] = useState<SubscriptionAccount[] | null>(null);
	const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);

	const load = useCallback(async () => {
		const r = await call((c) => c.rpc("subscription.accounts", { provider }));
		setAccounts(r?.accounts ?? []);
	}, [provider]);
	useEffect(() => {
		void load();
	}, [load, revision]);

	if (accounts === null || accounts.length === 0) return null;
	const single = accounts.length === 1;

	const switchTo = async (id: string) => {
		const r = await call((c) => c.rpc("subscription.switchAccount", { provider, id }));
		if (!r) return;
		setAccounts(r.accounts);
		const next = r.accounts.find((a) => a.id === id);
		toast(t("switched", { name: next?.name ?? id }));
		onSwitched();
	};

	const commitRename = async () => {
		if (!renaming) return;
		const r = await call((c) => c.rpc("subscription.renameAccount", { provider, id: renaming.id, name: renaming.text }));
		setRenaming(null);
		if (!r) return;
		setAccounts(r.accounts);
		toast(t("renamed"));
	};

	const remove = async (a: SubscriptionAccount) => {
		if (!(await confirmDialog(t("confirmRemove", { name: a.name })))) return;
		const r = await call((c) => c.rpc("subscription.removeAccount", { provider, id: a.id }));
		if (!r) return;
		setAccounts(r.accounts);
		toast(t("removed", { name: a.name }));
		if (a.current) onSwitched();
	};

	return (
		<div className="mt-3 space-y-1 rounded-lg border hairline bg-ink-950/40 p-2 text-sm">
			<div className="flex items-center justify-between px-1 pb-1">
				<span className="text-xs text-ink-400">{t("accounts", { n: accounts.length })}</span>
				<Button variant="outline" disabled={Boolean(flow)} onClick={onStartAnother}>
					<Plus className="size-4" /> {t("addAccount")}
				</Button>
			</div>
			{accounts.map((a) => (
				<div
					key={a.id}
					className={a.current ? "flex items-center gap-2.5 rounded-md bg-ember-500/10 px-2 py-1.5 shadow-[inset_2px_0_0] shadow-ember-500" : "flex items-center gap-2.5 rounded-md px-2 py-1.5"}
				>
					<button
						type="button"
						className={a.current ? "size-3.5 shrink-0 rounded-full border-[4px] border-ember-500" : "size-3.5 shrink-0 rounded-full border-[1.5px] border-ink-600 hover:border-ember-400"}
						title={single || a.current ? undefined : t("switchTo")}
						aria-label={t("switchTo")}
						aria-disabled={a.current || single || undefined}
						onClick={() => {
							if (!a.current && !single) void switchTo(a.id);
						}}
					/>
					<div className="min-w-0 flex-1">
						{renaming?.id === a.id ? (
							<Input
								className="max-w-64"
								value={renaming.text}
								autoFocus
								onChange={(e) => setRenaming({ id: a.id, text: e.target.value })}
								onBlur={() => void commitRename()}
								onKeyDown={(e) => {
									if (e.key === "Enter") void commitRename();
									if (e.key === "Escape") setRenaming(null);
								}}
							/>
						) : (
							<div className="flex items-center gap-1.5">
								<span className="truncate">{a.name}</span>
								{a.current && <Badge tone="ember">{t("current")}</Badge>}
							</div>
						)}
						{a.email && a.email !== a.name && <div className="truncate font-mono text-xs text-ink-500">{a.email}</div>}
					</div>
					<Button variant="ghost" onClick={() => setRenaming({ id: a.id, text: a.name })}>
						{t("rename")}
					</Button>
					<Button variant="ghost" onClick={() => void remove(a)}>
						{t("remove")}
					</Button>
				</div>
			))}
			<p className="px-1 pt-1 text-xs text-ink-500">{t("addHint")}</p>
		</div>
	);
}

function untilText(iso: string): string {
	const ms = Date.parse(iso) - Date.now();
	if (!(ms > 0)) return "0m";
	const min = Math.ceil(ms / 60_000);
	if (min < 60) return `${min}m`;
	const h = Math.floor(min / 60);
	return h < 48 ? `${h}h ${min % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

interface QuotaBarsProps {
	provider: string;
}

/** Live allowance of one signed-in plan: a bar per window, read again every minute and on demand. */
function QuotaBars({ provider }: QuotaBarsProps) {
	const t = useT(M);
	const [quota, setQuota] = useState<SubscriptionQuota | null>(null);
	const [busy, setBusy] = useState(false);

	const load = useCallback(async () => {
		setBusy(true);
		const q = await call((c) => c.rpc("subscription.quota", { provider }));
		setBusy(false);
		if (q) setQuota(q);
	}, [provider]);
	useEffect(() => {
		void load();
		const timer = setInterval(() => void load(), QUOTA_MS);
		return () => clearInterval(timer);
	}, [load]);

	if (quota && !quota.supported) return null;
	return (
		<div className="mt-3 space-y-2 rounded-lg border hairline bg-ink-950/40 p-3 text-xs">
			<div className="flex items-center justify-between text-ink-400">
				<span>
					{t("quota")}
					{quota?.plan ? ` · ${quota.plan}` : ""}
				</span>
				<button type="button" className="rounded p-1 hover:bg-ink-800" title={t("quotaRefresh")} aria-label={t("quotaRefresh")} onClick={() => void load()}>
					<RefreshCw className={busy ? "size-3.5 animate-spin" : "size-3.5"} />
				</button>
			</div>
			{!quota && <LoaderCircle className="size-4 animate-spin text-ink-500" />}
			{quota?.error && <p className="text-ink-400">{t("quotaFailed", { error: quota.error })}</p>}
			{quota?.windows.map((w) => (
				<div key={w.id} className="space-y-1">
					<div className="flex items-baseline justify-between gap-2">
						<span className="truncate font-mono text-ink-300">{w.label}</span>
						<span className="shrink-0 text-ink-500">
							{t("quotaUsed", { n: Math.round(w.usedPercent) })}
							{w.resetsAt ? ` · ${t("quotaReset", { when: untilText(w.resetsAt) })}` : ""}
						</span>
					</div>
					<div className="h-1.5 overflow-hidden rounded-full bg-ink-800">
						<div className={w.usedPercent >= 90 ? "h-full bg-red-500" : w.usedPercent >= 70 ? "h-full bg-amber-400" : "h-full bg-moss-400"} style={{ width: `${w.usedPercent}%` }} />
					</div>
				</div>
			))}
		</div>
	);
}

interface ModelManagerProps {
	provider: string;
}

/** Every model of one signed-in vendor with a checkbox; unchecked ones are hidden from the model pickers. */
function ModelManager({ provider }: ModelManagerProps) {
	const t = useT(M);
	const [models, setModels] = useState<SubscriptionModel[] | null>(null);
	const [query, setQuery] = useState("");

	useEffect(() => {
		void call((c) => c.rpc("subscription.models", { provider })).then((r) => setModels(r ?? []));
	}, [provider]);

	const save = async (hidden: string[]) => {
		const next = await call((c) => c.rpc("subscription.setHidden", { provider, hidden }));
		if (!next) return;
		setModels(next);
		await refreshModels();
	};
	const hiddenIds = (models ?? []).filter((m) => m.hidden).map((m) => m.id);
	const toggle = (id: string) => void save(hiddenIds.includes(id) ? hiddenIds.filter((x) => x !== id) : [...hiddenIds, id]);

	const q = query.trim().toLowerCase();
	const shown = (models ?? []).filter((m) => !q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
	return (
		<div className="mt-3 space-y-2 rounded-lg border hairline bg-ink-950/40 p-3 text-sm">
			<p className="text-xs text-ink-500">{t("manageHint")}</p>
			{models === null && <LoaderCircle className="size-4 animate-spin text-ink-500" />}
			{models && (
				<>
					<div className="flex flex-wrap items-center gap-2">
						<Input className="min-w-0 flex-1" value={query} placeholder={t("search")} onChange={(e) => setQuery(e.target.value)} />
						<span className="text-xs text-ink-500">{t("visibleCount", { n: models.length - hiddenIds.length, total: models.length })}</span>
						<Button onClick={() => void save([])}>{t("showAll")}</Button>
						<Button onClick={() => void save(models.map((m) => m.id))}>{t("hideAll")}</Button>
					</div>
					<div className="max-h-64 space-y-0.5 overflow-y-auto">
						{shown.map((m) => (
							<label key={m.id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 hover:bg-ink-800">
								<input type="checkbox" checked={!m.hidden} onChange={() => toggle(m.id)} />
								<span className="truncate">{m.name}</span>
								{m.name !== m.id && <span className="truncate font-mono text-xs text-ink-500">{m.id}</span>}
							</label>
						))}
					</div>
				</>
			)}
		</div>
	);
}
