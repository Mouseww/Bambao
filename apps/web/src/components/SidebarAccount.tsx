import clsx from "clsx";
import { Bell, Check, Coins, LogOut, Monitor, Server, Settings, Settings2, Trash2, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { clearSession, isTauri, localSupported, saveMode, saveRemote } from "../lib/backend.ts";
import type { BackendTarget } from "../lib/client.ts";
import { loadInvite, startLogin, useCenter, useCenterBalance } from "../lib/center.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { loadPlatforms, PLATFORMS_CHANGED, platformName, samePlatform, switchLocal, switchPlatform } from "../lib/platforms.ts";
import { deleteNotices, isUnread, markNoticesRead, useNoticePolling, useNotices, useUnreadCount } from "../lib/notices.ts";
import { usePrefs } from "../lib/prefs.ts";
import { openSettings, useStore } from "../lib/store.ts";
import { Coachmark } from "./Coachmark.tsx";
import { InviteCard } from "./InviteCard.tsx";
import { Avatar, openProfile } from "./Profile.tsx";
import { usePopover } from "./TitleBar.tsx";
import { Dialog } from "./ui.tsx";

const M = defineMessages({
	zh: {
		local: "本机",
		connected: "已连接",
		connecting: "正在连接…",
		settings: "设置",
		profile: "个人资料",
		server: "切换服务器",
		manage: "管理平台…",
		disconnect: "断开连接",
		notices: "通知",
		noNotices: "暂无通知",
		markAll: "全部已读",
		clearAll: "清空",
		delete: "删除",
		points: "积分",
		invite: "邀请赚积分",
		login: "登录",
		loginTitle: "登录 Bambao",
		loginSub: "注册即送积分",
		waiting: "等待授权…",
		account: "Bambao 账号",
		lowPoints: "快用完了",
	},
	en: {
		local: "This device",
		connected: "Connected",
		connecting: "Connecting…",
		settings: "Settings",
		profile: "Profile",
		server: "Switch server",
		manage: "Manage platforms…",
		disconnect: "Disconnect",
		notices: "Notifications",
		noNotices: "Nothing yet",
		markAll: "Mark all read",
		clearAll: "Clear all",
		delete: "Delete",
		points: "points",
		invite: "Invite & earn",
		login: "Sign in",
		loginTitle: "Sign in to Bambao",
		loginSub: "Free points on sign-up",
		waiting: "Waiting…",
		account: "Bambao account",
		lowPoints: "running low",
	},
});

const tap = "rounded-lg transition-colors hover:bg-[rgb(var(--hair)/0.06)]";
const row = "flex min-h-8 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm text-ink-200 transition-colors hover:bg-[rgb(var(--hair)/0.06)] max-md:min-h-11";

/** The saved platforms' names follow edits made in the Platforms page. */
function usePlatformsVersion(): void {
	const [, bump] = useState(0);
	useEffect(() => {
		const h = () => bump((n) => n + 1);
		window.addEventListener(PLATFORMS_CHANGED, h);
		return () => window.removeEventListener(PLATFORMS_CHANGED, h);
	}, []);
}

/** Servers to switch to, the platforms page and disconnecting: everything about where the app is connected. */
function ServerMenu({ target, onPick, onDisconnect }: { target: BackendTarget; onPick: () => void; onDisconnect: () => void }) {
	const t = useT(M);
	const [canLocal, setCanLocal] = useState(false);
	useEffect(() => {
		if (isTauri()) void localSupported().then(setCanLocal);
	}, []);
	const local = target.label === "local";
	const list = loadPlatforms();
	// A server reached by address but never saved still shows, ticked, so the menu always says where the app is.
	const unsaved = !local && !list.some((p) => samePlatform(p.url, target.httpBase));
	const any = canLocal || unsaved || list.length > 0;
	const pick = (run: () => void) => () => {
		onPick();
		run();
	};
	return (
		<div role="menu" className="absolute right-2 bottom-full left-2 z-40 mb-1 animate-rise rounded-xl border border-ink-700 bg-pop p-1 shadow-[0_12px_32px_rgb(0_0_0/0.14)]">
			<div className="max-h-64 overflow-y-auto">
				{unsaved && (
					<div role="menuitemradio" aria-checked className={clsx(row, "hover:bg-transparent")} title={target.httpBase}>
						<Server className="size-4 shrink-0 text-ink-400" />
						<span className="min-w-0 flex-1 truncate">{target.label}</span>
						<Check className="size-3.5 shrink-0 text-ink-300" />
					</div>
				)}
				{canLocal && (
					<button type="button" role="menuitemradio" aria-checked={local} onClick={pick(() => !local && void switchLocal())} className={row}>
						<Monitor className="size-4 text-ink-400" />
						<span className="flex-1">{t("local")}</span>
						{local && <Check className="size-3.5 text-ink-300" />}
					</button>
				)}
				{list.map((p) => {
					const active = !local && samePlatform(p.url, target.httpBase);
					return (
						<button key={p.id} type="button" role="menuitemradio" aria-checked={active} title={p.url} onClick={pick(() => !active && switchPlatform(p))} className={row}>
							<Server className="size-4 shrink-0 text-ink-400" />
							<span className="min-w-0 flex-1 truncate">{p.name}</span>
							{active && <Check className="size-3.5 shrink-0 text-ink-300" />}
						</button>
					);
				})}
			</div>
			{any && <div className="mx-2 my-1 h-px bg-ink-800" />}
			<button type="button" role="menuitem" onClick={pick(() => openSettings("platforms"))} className={row}>
				<Settings2 className="size-4 text-ink-400" />
				{t("manage")}
			</button>
			<button
				type="button"
				role="menuitem"
				onClick={pick(() => {
					saveRemote(null);
					saveMode(null);
					clearSession(target);
					onDisconnect();
				})}
				className={clsx(row, "hover:text-rose-400")}
			>
				<LogOut className="size-4 text-ink-400" />
				{t("disconnect")}
			</button>
		</div>
	);
}

const LEVEL_DOT = { info: "bg-ink-500", success: "bg-moss-400", warning: "bg-ember-400", critical: "bg-rose-500" } as const;

/** The bell: announcements (also signed out) and personal messages in one small list. Opening it does not mark anything read. */
function NoticeBell() {
	const t = useT(M);
	const { open, setOpen, ref } = usePopover();
	const items = useNotices((s) => s.items);
	const read = useNotices((s) => s.read);
	const unread = useUnreadCount();
	return (
		<div ref={ref} className="shrink-0">
			{open && (
				<div role="dialog" aria-label={t("notices")} className="absolute right-2 bottom-full left-2 z-40 mb-1 animate-rise rounded-xl border border-ink-700 bg-pop p-1 shadow-[0_12px_32px_rgb(0_0_0/0.14)]">
					<div className="flex items-center justify-between px-2.5 py-1.5 text-xs text-ink-500">
						<span>{t("notices")}</span>
						<span className="flex items-center gap-3">
						{unread > 0 && (
							<button type="button" onClick={() => void markNoticesRead()} className="hover:text-ink-200">
								{t("markAll")}
							</button>
						)}
							{items.length > 0 && (
								<button type="button" onClick={() => void deleteNotices()} className="hover:text-rose-400">
									{t("clearAll")}
								</button>
							)}
						</span>
					</div>
					<div className="max-h-80 overflow-y-auto">
						{items.length === 0 && <div className="px-2.5 py-6 text-center text-sm text-ink-500">{t("noNotices")}</div>}
						{items.map((n) => (
							<div key={`${n.source}:${n.id}`} className="group relative">
								<button type="button" onClick={() => void markNoticesRead([n.id])} className={clsx(row, "items-start pr-9")}>
									<span className={clsx("mt-1.5 size-2 shrink-0 rounded-full", isUnread(n, read) ? LEVEL_DOT[n.level] : "bg-transparent ring-1 ring-ink-700")} />
									<span className="min-w-0 flex-1">
										<span className={clsx("block truncate", isUnread(n, read) ? "font-medium text-ink-100" : "text-ink-400")}>{n.title}</span>
										{n.body && <span className="line-clamp-2 text-xs text-ink-500">{n.body}</span>}
									</span>
								</button>
								<button
									type="button"
									onClick={() => void deleteNotices([n.id])}
									title={t("delete")}
									aria-label={t("delete")}
									className="absolute top-1 right-1 grid size-7 place-items-center rounded-md text-ink-500 opacity-0 transition-opacity hover:text-rose-400 focus-visible:opacity-100 group-hover:opacity-100 max-md:opacity-100"
								>
									<Trash2 className="size-3.5" />
								</button>
							</div>
						))}
					</div>
				</div>
			)}
			<button type="button" onClick={() => setOpen(!open)} aria-expanded={open} title={t("notices")} aria-label={t("notices")} className={clsx(tap, "relative grid size-8 place-items-center text-ink-400 hover:text-ink-100 max-md:size-11")}>
				<Bell className="size-4" />
				{unread > 0 && <span className="absolute top-0.5 right-0.5 grid min-w-4 place-items-center rounded-full bg-rose-500 px-1 text-[10px] leading-4 text-white">{unread > 9 ? "9+" : unread}</span>}
			</button>
		</div>
	);
}

const LOW_POINTS = 100;

/** Whether the signed-in site runs its invite-for-points campaign. */
function useInviteEnabled(userId: string | undefined): boolean {
	const [enabled, setEnabled] = useState(false);
	useEffect(() => {
		setEnabled(false);
		if (!userId) return;
		let alive = true;
		void loadInvite().then((r) => {
			if (alive) setEnabled("info" in r && r.info.enabled);
		});
		return () => {
			alive = false;
		};
	}, [userId]);
	return enabled;
}

/** The account line: avatar (profile), name and balance (account page), and the one action that fits the state. */
function AccountLine() {
	const t = useT(M);
	const profileName = usePrefs((p) => p.profileName);
	const status = useCenter((s) => s.status);
	const phase = useCenter((s) => s.phase);
	const delta = useCenter((s) => s.delta);
	useCenterBalance();
	const signedIn = status?.loggedIn === true;
	const name = profileName || status?.user?.nickname || status?.user?.id || "";
	const points = status?.points;
	const low = signedIn && points !== undefined && points < LOW_POINTS;
	const canInvite = useInviteEnabled(signedIn ? status?.user?.id : undefined);
	const [inviting, setInviting] = useState(false);
	const pill = "shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors max-md:min-h-9";
	return (
		<div className="flex items-center gap-2.5 pt-2.5 pr-2.5 pb-1.5 pl-3">
			<button type="button" onClick={() => openProfile()} title={t("profile")} aria-label={t("profile")} className="shrink-0 rounded-full">
				{signedIn || name ? (
					<Avatar name={name} fallback="B" className="size-8 text-sm" />
				) : (
					<span className="grid size-8 place-items-center rounded-full bg-ink-800 text-ink-400">
						<UserRound className="size-4" />
					</span>
				)}
			</button>
			<button type="button" onClick={() => openSettings("account")} title={t("account")} className={clsx(tap, "-ml-1 flex min-w-0 flex-1 flex-col px-1 py-0.5 text-left leading-tight")}>
				<span className="truncate text-sm font-medium text-ink-100">{signedIn ? name : t("loginTitle")}</span>
				{signedIn ? (
					<span className={clsx("flex items-center gap-1 text-xs", low ? "text-amber-400" : "text-ink-500")}>
						<Coins className="size-3.5 shrink-0" />
						<span className={clsx("font-semibold tabular-nums", !low && "text-ink-200")}>{points === undefined ? "—" : points.toLocaleString()}</span>
						<span className="truncate">{low ? `${t("points")} · ${t("lowPoints")}` : t("points")}</span>
						{delta !== null && delta !== 0 && <span className={clsx("animate-fade font-semibold tabular-nums", delta > 0 ? "text-ember-400" : "text-ink-500")}>{delta > 0 ? `+${delta}` : delta}</span>}
					</span>
				) : (
					status && <span className="truncate text-xs text-ink-500">{t("loginSub")}</span>
				)}
			</button>
			{signedIn && canInvite && (
				<button type="button" onClick={() => setInviting(true)} className={clsx(pill, low ? "bg-amber-400/15 text-amber-400 hover:bg-amber-400/25" : "bg-ember-600 text-white hover:bg-ember-500")}>
					{t("invite")}
				</button>
			)}
			{/* Portalled: the sidebar (and the mobile drawer's transform) would otherwise box the dialog in. */}
			{inviting &&
				createPortal(
					<div className="fixed inset-0 z-[150]">
						<Dialog title={t("invite")} onClose={() => setInviting(false)}>
							<InviteCard />
						</Dialog>
					</div>,
					document.body,
				)}
			{status && !signedIn && (
				<button type="button" disabled={phase === "starting"} onClick={() => (phase === "waiting" ? openSettings("account") : (openSettings("account"), void startLogin()))} className={clsx(pill, "bg-ink-100 text-ink-950 hover:opacity-90 disabled:opacity-60")}>
					{phase === "waiting" ? t("waiting") : t("login")}
				</button>
			)}
		</div>
	);
}

/**
 * The foot of the sidebar: the Bambao account line (avatar opens the profile, name and balance open the account page, a
 * invite or sign-in button) above a thin status bar with where the app is connected (opens the server menu), the bell
 * and the settings gear. The version and "About" live in settings.
 */
export function SidebarAccount({ target, onDisconnect }: { target: BackendTarget; onDisconnect: () => void }) {
	const t = useT(M);
	const conn = useStore((s) => s.conn);
	const { open, setOpen, ref } = usePopover();
	usePlatformsVersion();
	useNoticePolling();
	const local = target.label === "local";
	const place = local ? t("local") : platformName(target.httpBase, target.label);
	const mod = /Mac|iPhone|iPad/i.test(navigator.platform) ? "⌘" : "Ctrl";
	const Machine = local ? Monitor : Server;
	const ok = conn === "open";

	return (
		<div ref={ref} className="relative border-t hairline">
			{open && <ServerMenu target={target} onPick={() => setOpen(false)} onDisconnect={onDisconnect} />}
			<AccountLine />
			<div className="flex h-9 items-center gap-0.5 border-t hairline pr-1.5 pl-2 max-md:h-12">
				<button
					type="button"
					onClick={() => setOpen(!open)}
					aria-expanded={open}
					title={t("server")}
					className={clsx(tap, "flex min-w-0 items-center gap-1.5 px-1.5 py-1 text-xs", ok ? "text-ink-500 hover:text-ink-200" : "text-amber-400", open && "bg-[rgb(var(--hair)/0.06)]")}
				>
					<span className={clsx("size-1.5 shrink-0 rounded-full", ok ? "bg-moss-400" : "animate-breathe bg-amber-400")} />
					<Machine className="size-3.5 shrink-0" />
					<span className="truncate">{`${place} · ${ok ? t("connected") : t("connecting")}`}</span>
				</button>
				<span className="flex-1" />
				<NoticeBell />
				<button type="button" data-hint="settings" onClick={() => openSettings()} title={`${t("settings")} (${mod} ,)`} aria-label={t("settings")} className={clsx(tap, "grid size-8 shrink-0 place-items-center text-ink-400 hover:text-ink-100 max-md:size-11")}>
					<Settings className="size-4" />
				</button>
				<Coachmark id="settings" />
			</div>
		</div>
	);
}
