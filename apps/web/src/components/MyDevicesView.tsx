// Settings → 我的设备: the devices signed in to the same Bambao account, the switch that lets them use this machine, and
// which of them this machine is running for right now. Drawn after panel 5 of docs/mockups/own-device-models.html.
import type { MyDeviceInfo, ServingInfo } from "@bambao/protocol";
import clsx from "clsx";
import { ExternalLink, LoaderCircle, LogIn } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { cancelLogin, startLogin, useCenter } from "../lib/center.ts";
import { elapsed, type Elapsed, lastSeen, loadDevices, servingName, showsNotOpen, useDevices, useNow } from "../lib/devices.ts";
import { localizeError } from "../lib/errors.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { openExternal } from "../lib/links.ts";
import { usePrefs } from "../lib/prefs.ts";
import { toast, useStore } from "../lib/store.ts";
import { Toggle } from "./SettingsView.tsx";
import { Button, PageHeader } from "./ui.tsx";

export const DEVICES_MESSAGES = defineMessages({
	zh: {
		title: "我的设备",
		subtitle: "登录同一个 Bambao 账号的设备会自动出现在这里，可以互相使用模型和 Agent。",
		open: "允许我的其他设备使用本机的模型和 Agent",
		openHint: "关闭后，其他设备的选择器里会显示本机「未开放」。会话和文件始终留在发起的那台设备上。",
		serving: "正在为其他设备运行",
		devices: "这个账号下的设备",
		self: "本机",
		notOpen: "未开放",
		safetyCode: "安全码",
		footer: "安全码是每台设备独有的标识，可以在两台设备上对照是否一致。不再使用的设备请在 Bambao 账号后台移出。",
		disconnect: "断开",
		sessions: "{n} 个会话",
		uses: "使用 {models}",
		modelSep: "、",
		ran: "已运行 {d}",
		ranUnderMinute: "不到 1 分钟",
		ranMinutes: "{n} 分钟",
		ranHours: "{h} 小时",
		ranHoursMinutes: "{h} 小时 {m} 分钟",
		seenOnline: "在线",
		seenNever: "离线",
		seenJustNow: "刚刚在线",
		seenMinutes: "{n} 分钟前在线",
		seenHours: "{n} 小时前在线",
		seenYesterday: "昨天在线",
		seenDays: "{n} 天前在线",
		seenDate: "{date} 在线",
		signedOut: "登录 Bambao 账号后，同一账号下的设备会出现在这里。",
		login: "登录 / 注册",
		waitingBody: "已在浏览器打开授权页。在页面里确认授权码 {code} 后，这里会自动完成登录。",
		reopen: "重新打开授权页",
		cancel: "取消",
		notConnected: "暂时连不上 Bambao 服务，设备状态可能不是最新的。",
		failed: "操作失败：{e}",
	},
	en: {
		title: "My devices",
		subtitle: "Devices signed in to the same Bambao account show up here on their own and can use each other's models and agents.",
		open: "Let my other devices use this machine's models and agents",
		openHint: "When off, other devices show this machine as \"Not open\" in their pickers. Chats and files always stay on the device that started them.",
		serving: "Running for other devices",
		devices: "Devices on this account",
		self: "This device",
		notOpen: "Not open",
		safetyCode: "Safety code",
		footer: "The safety code is unique to each device; compare it on both devices to check they match. Remove devices you no longer use in your Bambao account dashboard.",
		disconnect: "Disconnect",
		sessions: "{n} sessions",
		uses: "using {models}",
		modelSep: ", ",
		ran: "running for {d}",
		ranUnderMinute: "under 1 min",
		ranMinutes: "{n} min",
		ranHours: "{h} h",
		ranHoursMinutes: "{h} h {m} min",
		seenOnline: "Online",
		seenNever: "Offline",
		seenJustNow: "Seen just now",
		seenMinutes: "Seen {n} min ago",
		seenHours: "Seen {n} h ago",
		seenYesterday: "Seen yesterday",
		seenDays: "Seen {n} days ago",
		seenDate: "Seen {date}",
		signedOut: "Sign in to your Bambao account and the devices on that account show up here.",
		login: "Sign in / Sign up",
		waitingBody: "The approval page opened in your browser. Confirm code {code} there and this completes on its own.",
		reopen: "Reopen approval page",
		cancel: "Cancel",
		notConnected: "Cannot reach the Bambao service right now; device states may be out of date.",
		failed: "Failed: {e}",
	},
});

type T = (key: keyof (typeof DEVICES_MESSAGES)["zh"], vars?: Record<string, string | number>) => string;

function errText(err: unknown): string {
	return localizeError(err instanceof Error ? err.message : String(err));
}

function ranText(t: T, e: Elapsed): string {
	const d = e.key === "ranUnderMinute" ? t(e.key) : e.key === "ranMinutes" ? t(e.key, { n: e.n }) : e.key === "ranHours" ? t(e.key, { h: e.h }) : t(e.key, { h: e.h, m: e.m });
	return t("ran", { d });
}

/** One device this machine is running for, with its "断开" button. Shared by this page and the title bar popover. */
export function ServingRow({ s, now, withModels }: { s: ServingInfo; now: number; withModels?: boolean }) {
	const t = useT(DEVICES_MESSAGES);
	const [busy, setBusy] = useState(false);
	const parts = [t("sessions", { n: s.sessions }), ...(withModels && s.models.length > 0 ? [t("uses", { models: s.models.join(t("modelSep")) })] : []), ranText(t, elapsed(s.since, now))];
	const disconnect = async () => {
		const client = useStore.getState().client;
		if (!client) return;
		setBusy(true);
		try {
			await client.rpc("devices.disconnect", { id: s.deviceId });
		} catch (err) {
			toast(t("failed", { e: errText(err) }), "error");
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="flex items-center gap-3 px-4 py-2.5">
			<span className="size-2 shrink-0 rounded-full bg-moss-400" />
			<div className="min-w-0 flex-1">
				<div className="truncate text-sm text-ink-100">{servingName(s)}</div>
				<div className="truncate text-xs text-ink-500">{parts.join(" · ")}</div>
			</div>
			<Button variant="outline" disabled={busy} onClick={() => void disconnect()} className="px-2.5 py-1 text-xs max-md:min-h-9">
				{t("disconnect")}
			</Button>
		</div>
	);
}

function DeviceRow({ d, now }: { d: MyDeviceInfo; now: number }) {
	const t = useT(DEVICES_MESSAGES);
	const lang = usePrefs((p) => p.lang);
	const seen = lastSeen(d.online, d.lastSeenAt, now, lang);
	const seenText = "n" in seen ? t(seen.key, { n: seen.n }) : "date" in seen ? t(seen.key, { date: seen.date }) : t(seen.key);
	const detail = [d.platform, ...(showsNotOpen(d) ? [t("notOpen")] : [])].filter(Boolean).join(" · ");
	return (
		<div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
			<span className={clsx("size-2 shrink-0 rounded-full", d.online ? "bg-moss-400" : "bg-ink-600")} />
			<div className="min-w-0 flex-1">
				<div className="flex items-center text-sm text-ink-100">
					<span className="truncate">{d.name}</span>
					{d.self && <span className="ml-1.5 shrink-0 rounded-[5px] border border-ink-700 px-1.5 text-[11px] leading-4 text-ink-400">{t("self")}</span>}
				</div>
				{detail && <div className="truncate text-xs text-ink-500">{detail}</div>}
			</div>
			<span className="w-36 shrink-0 text-xs whitespace-nowrap text-ink-500">{seenText}</span>
			<span className="w-36 shrink-0 text-xs whitespace-nowrap text-ink-500">
				{t("safetyCode")} <span className="rounded-md bg-ink-850 px-1.5 py-0.5 font-mono text-ink-300">{d.fingerprint}</span>
			</span>
		</div>
	);
}

function SignInPrompt() {
	const t = useT(DEVICES_MESSAGES);
	const phase = useCenter((s) => s.phase);
	const login = useCenter((s) => s.login);
	return (
		<section className="space-y-3 rounded-xl border hairline bg-ink-900/60 p-5">
			<p className="text-sm text-ink-400">{t("signedOut")}</p>
			{phase === "waiting" && login ? (
				<div className="space-y-3">
					<p className="flex items-start gap-2 text-sm text-ink-300">
						<LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin" />
						<span>{t("waitingBody", { code: login.userCode })}</span>
					</p>
					<div className="flex gap-2">
						<Button variant="outline" onClick={() => void openExternal(login.verifyUrl)}>
							<ExternalLink className="size-4" /> {t("reopen")}
						</Button>
						<Button variant="ghost" onClick={cancelLogin}>
							{t("cancel")}
						</Button>
					</div>
				</div>
			) : (
				<Button variant="primary" disabled={phase === "starting"} onClick={() => void startLogin()}>
					{phase === "starting" ? <LoaderCircle className="size-4 animate-spin" /> : <LogIn className="size-4" />} {t("login")}
				</Button>
			)}
		</section>
	);
}

const BOX = "divide-y divide-[rgb(var(--hair)/var(--hair-a))] rounded-xl border hairline bg-ink-900/50";
const SEC = "mb-2 text-xs font-semibold tracking-wide text-ink-500";

export function MyDevicesView() {
	const t = useT(DEVICES_MESSAGES);
	const state = useDevices((s) => s.state);
	const error = useDevices((s) => s.error);
	const now = useNow();
	const [busy, setBusy] = useState(false);
	// Read again on opening the page, so it is fresh even if a push was missed while disconnected.
	useEffect(() => {
		void loadDevices(useStore.getState().client);
	}, []);

	const setOpen = async (open: boolean) => {
		const client = useStore.getState().client;
		if (!client) return;
		setBusy(true);
		try {
			// The server pushes devices.changed afterwards, which reads the list again.
			await client.rpc("devices.setOpen", { open });
		} catch (err) {
			toast(t("failed", { e: errText(err) }), "error");
		} finally {
			setBusy(false);
		}
	};

	let body: ReactNode;
	if (!state) {
		body = error ? <p className="text-sm break-words text-rose-400">{localizeError(error)}</p> : <LoaderCircle className="size-5 animate-spin text-ink-500" />;
	} else if (!state.signedIn) {
		body = <SignInPrompt />;
	} else {
		body = (
			<>
				{!state.connected && <p className="rounded-lg border border-ink-700 bg-ink-900/60 px-3.5 py-2.5 text-sm text-ink-300">{t("notConnected")}</p>}
				<div className={BOX}>
					<div className="flex items-center gap-4 px-4 py-3.5">
						<div className="min-w-0 flex-1">
							<div className="text-sm text-ink-100">{t("open")}</div>
							<div className="mt-0.5 text-xs text-ink-500">{t("openHint")}</div>
						</div>
						<Toggle checked={state.open} disabled={busy} onChange={(v) => void setOpen(v)} />
					</div>
				</div>
				{state.serving.length > 0 && (
					<section>
						<h2 className={SEC}>{t("serving")}</h2>
						<div className={BOX}>
							{state.serving.map((s) => (
								<ServingRow key={s.deviceId} s={s} now={now} withModels />
							))}
						</div>
					</section>
				)}
				{state.devices.length > 0 && (
					<section>
						<h2 className={SEC}>{t("devices")}</h2>
						<div className={BOX}>
							{state.devices.map((d) => (
								<DeviceRow key={d.id} d={d} now={now} />
							))}
						</div>
						<p className="mt-2 text-xs text-ink-500">{t("footer")}</p>
					</section>
				)}
			</>
		);
	}

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
			<PageHeader title={t("title")} subtitle={t("subtitle")} />
			<div className="max-w-3xl space-y-5 px-4 pb-8 @3xl:px-8">{body}</div>
		</div>
	);
}
