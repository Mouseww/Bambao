import { useCallback, useEffect, useRef, useState } from "react";
import type { ServerUpdateView } from "@bambao/protocol";
import { isDesktopShell, loadMode } from "../lib/backend.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { usePrefs } from "../lib/prefs.ts";
import { useStore } from "../lib/store.ts";
import { Row, Section } from "./SettingsView.tsx";
import { Button } from "./ui.tsx";

const M = defineMessages({
	zh: {
		title: "服务端更新",
		label: "更新所连接的服务端",
		hint: "当前连接的服务端由桌面应用托管，可以从这里直接检查并更新它（更新后它所在的应用会重启，进行中的任务将被中断）。服务端版本：{v}",
		unknownVersion: "未知",
		check: "检查更新",
		unmanaged: "此服务端没有桌面应用托管，需在服务端设置 BAMBAO_UPDATE_COMMAND（或源码部署时设 BAMBAO_SELF_UPDATE=1）后才能从这里更新。",
		checking: "正在检查…",
		uptodate: "服务端已是最新版本。",
		available: "服务端有新版本 {v}",
		update: "更新服务端",
		downloading: "正在下载服务端更新… {p}",
		restarting: "下载完成，服务端正在重启，稍候会自动重连…",
		failed: "失败：{e}",
	},
	en: {
		title: "Server update",
		label: "Update the connected server",
		hint: "The connected server is hosted by a desktop app, so you can check for and install its update from here (the app restarts and running tasks are interrupted). Server version: {v}",
		unknownVersion: "unknown",
		check: "Check for updates",
		unmanaged: "This server is not hosted by a desktop app. Set BAMBAO_UPDATE_COMMAND (or BAMBAO_SELF_UPDATE=1 for a git checkout) on it to update from here.",
		checking: "Checking…",
		uptodate: "The server is up to date.",
		available: "Server update {v} is available",
		update: "Update server",
		downloading: "Downloading the server update… {p}",
		restarting: "Downloaded; the server is restarting and this page will reconnect…",
		failed: "Failed: {e}",
	},
});

/** Updates the server this client is connected to, when that is not the app the user is looking at (a remote server, or a browser). */
export function ServerUpdateSection() {
	const t = useT(M);
	const conn = useStore((s) => s.conn);
	const preview = usePrefs((s) => s.previewChannel);
	const [view, setView] = useState<ServerUpdateView | null>(null);
	const [installing, setInstalling] = useState(false);
	const alive = useRef(true);
	// The app's own server is updated together with the app, by the row above.
	const ownServer = isDesktopShell() && loadMode() === "local";

	const refresh = useCallback(async () => {
		const client = useStore.getState().client;
		if (!client) return;
		try {
			const v = await client.rpc("server.update.get", {});
			if (alive.current) setView(v);
		} catch {
			// An older server does not know the call; one that is restarting answers again soon.
		}
	}, []);

	useEffect(() => {
		alive.current = true;
		if (!ownServer && conn === "open") void refresh();
		return () => {
			alive.current = false;
		};
	}, [ownServer, conn, refresh]);

	const busy = view?.phase === "checking" || view?.phase === "installing" || installing;
	useEffect(() => {
		if (!busy || ownServer) return;
		const timer = setInterval(() => void refresh(), 1000);
		return () => clearInterval(timer);
	}, [busy, ownServer, refresh]);

	// The server went away to restart: once it is back, the update is over.
	useEffect(() => {
		if (installing && conn === "open" && view?.phase !== "installing") setInstalling(false);
	}, [installing, conn, view?.phase]);

	if (ownServer || !view) return null;
	if (!view.managed)
		return (
			<Section title={t("title")}>
				<Row label={t("label")} hint={t("unmanaged")}>
					<Button variant="outline" disabled>
						{t("update")}
					</Button>
				</Row>
			</Section>
		);
	const call = async (method: "server.update.check" | "server.update.install") => {
		const client = useStore.getState().client;
		if (!client) return;
		try {
			setView(method === "server.update.check" ? await client.rpc(method, { preview }) : await client.rpc(method, {}));
			if (method === "server.update.install") setInstalling(true);
		} catch (e) {
			setView({ ...view, phase: "error", error: e instanceof Error ? e.message : String(e) });
		}
	};
	const pct = view.total ? `${Math.min(100, Math.round((view.received / view.total) * 100))}%` : `${(view.received / 1048576).toFixed(1)} MB`;
	const status =
		view.phase === "checking"
			? t("checking")
			: view.phase === "uptodate"
				? t("uptodate")
				: view.phase === "available"
					? t("available", { v: view.latest ?? "" })
					: view.phase === "installing"
						? view.received > 0 || view.total ? t("downloading", { p: pct }) : t("restarting")
						: view.phase === "error"
							? t("failed", { e: view.error ?? "" })
							: t("hint", { v: view.version ?? t("unknownVersion") });
	return (
		<Section title={t("title")}>
			<Row label={t("label")} hint={status}>
				{view.phase === "available" ? (
					<Button variant="primary" onClick={() => void call("server.update.install")}>
						{t("update")}
					</Button>
				) : (
					<Button variant="outline" disabled={busy} onClick={() => void call("server.update.check")}>
						{t("check")}
					</Button>
				)}
			</Row>
		</Section>
	);
}
