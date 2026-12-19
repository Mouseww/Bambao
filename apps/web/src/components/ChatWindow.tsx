import { lazy, Suspense, useEffect, useState } from "react";
import { discoverBackend, establishCookie, saveSession } from "../lib/backend.ts";
import { useCenter } from "../lib/center.ts";
import { BambaoClient } from "../lib/client.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { bindClient, setView, toggleWorkbenchKind, useStore } from "../lib/store.ts";
import { AppDialogHost } from "./AppDialog.tsx";
import { ChatView } from "./ChatView.tsx";
import { ConnectionBanner } from "./ConnectionBanner.tsx";
import { ContextMenuHost } from "./ContextMenuHost.tsx";
import { DialogHost } from "./DialogHost.tsx";
import { SessionPanel } from "./SessionPanel.tsx";
import { SubagentPanel } from "./SubagentPanel.tsx";
import { TitleBar } from "./TitleBar.tsx";
import { Toasts } from "./Toasts.tsx";
import { WorkbenchPanel } from "./WorkbenchPanel.tsx";

const Settings = lazy(() => import("./SettingsView.tsx").then((m) => ({ default: m.SettingsView })));
const Login = lazy(() => import("./AccountView.tsx").then((m) => ({ default: m.CenterLoginDialog })));

const M = defineMessages({
	zh: { retry: "重试", unavailable: "无法打开对话", login: "请在主窗口重新连接，然后重试。" },
	en: { retry: "Retry", unavailable: "Unable to open chat", login: "Reconnect in the main window, then retry." },
});

// A separate WebView owns its socket so closing or reloading the opener leaves the conversation usable.
export function ChatWindow() {
	const t = useT(M);
	const [failed, setFailed] = useState(false);
	const conn = useStore((s) => s.conn);
	const view = useStore((s) => s.view);
	const missing = useStore((s) => s.booted && !s.session && !s.opening);
	const title = useStore((s) => s.session?.name || s.title);
	const login = useCenter((s) => s.dialog);
	useEffect(() => { document.title = title ? `${title} · Bambao` : "Bambao"; }, [title]);
	useEffect(() => {
		let closed = false;
		let release: (() => void) | undefined;
		void discoverBackend().then((target) => {
			if (closed) return;
			if (!target) return setFailed(true);
			const client = new BambaoClient(target);
			client.onSession = (token) => saveSession(target, token);
			const unbind = bindClient(client);
			release = () => { unbind(); client.close(); };
			client.connect();
			void establishCookie(target);
		}).catch(() => { if (!closed) setFailed(true); });
		const onKey = (e: KeyboardEvent) => {
			const s = useStore.getState();
			if (e.key === "Escape" && s.view === "settings" && !e.defaultPrevented) setView("chat");
			if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "j" && s.session && s.view === "chat") {
				e.preventDefault();
				toggleWorkbenchKind("ask", s.session.cwd);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => { closed = true; release?.(); window.removeEventListener("keydown", onKey); };
	}, []);
	return <div className="forge-bg flex h-full flex-col">
		<TitleBar />
		<ConnectionBanner recovery={{ state: "idle" }} />
		<div className="relative flex min-h-0 flex-1">
			<main className="relative flex min-w-0 flex-1 flex-col">
				{failed || missing || conn === "unauthorized" ? (
					<div className="m-auto flex items-center gap-3 text-sm text-ink-400">
						{t(conn === "unauthorized" ? "login" : "unavailable")}
						<button type="button" className="rounded-lg bg-ink-800 px-3 py-2" onClick={() => location.reload()}>{t("retry")}</button>
					</div>
				) : view === "settings" ? <Suspense fallback={null}><Settings /></Suspense> : <ChatView />}
			</main>
			<WorkbenchPanel />
			<SubagentPanel />
			<SessionPanel />
		</div>
		<DialogHost />
		{login && <Suspense fallback={null}><Login /></Suspense>}
		<AppDialogHost />
		<ContextMenuHost />
		<Toasts />
	</div>;
}
