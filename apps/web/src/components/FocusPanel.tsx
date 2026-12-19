import type { ChatMessage, SessionEvent } from "@bambao/protocol";
import clsx from "clsx";
import { ArrowUp, Check, ChevronLeft, ChevronRight, Columns2, ExternalLink, Grid2X2, LayoutPanelLeft, LoaderCircle, Plus, Rows2, Star, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isDesktopShell } from "../lib/backend.ts";
import { submitChoice, useChoiceFor, useChoiceWatch } from "../lib/choice.ts";
import { layouts, useFocus } from "../lib/focus.ts";
import { defineMessages, tr, useT } from "../lib/i18n.ts";
import { type ActiveSession, detachedChat, fromSnapshot, openSession, reduce, toast, useStore } from "../lib/store.ts";
import { ChoicePanel } from "./ChoicePanel.tsx";
import { Markdown } from "./Markdown.tsx";
import { PermissionBar } from "./PermissionBar.tsx";

const M = defineMessages({
	zh: {
		panel: "关注面板", follow: "关注对话", remove: "取消关注", pop: "弹出独立窗口", blocked: "无法打开独立窗口，请检查弹窗权限", manage: "管理关注", close: "关闭", add: "添加关注", search: "搜索对话或工作区", empty: "没有匹配的对话", chat: "新对话", missing: "对话不可用", two: "左右双栏", three: "一大两小", four: "四格", six: "六格", prev: "上一页", next: "下一页", busy: "运行中", waiting: "等你回复", done: "已完成", reply: "发送消息…", send: "发送", queued: "已加入队列", retry: "重试", failed: "消息未送出，请重试", more: "打开完整对话", noText: "附件",
	},
	en: {
		panel: "Focus panel", follow: "Follow chat", remove: "Unfollow", pop: "Open in separate window", blocked: "Cannot open window. Check popup permissions.", manage: "Manage followed chats", close: "Close", add: "Follow a chat", search: "Search chats or workspaces", empty: "No matching chats", chat: "New chat", missing: "Chat unavailable", two: "Two columns", three: "One large, two small", four: "Four tiles", six: "Six tiles", prev: "Previous page", next: "Next page", busy: "Running", waiting: "Waiting for you", done: "Complete", reply: "Message…", send: "Send", queued: "Queued", retry: "Retry", failed: "Message not sent. Try again.", more: "Open full chat", noText: "Attachment",
	},
});
const button = "shrink-0 rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100";
const manageEvent = "bambao:manage-focus";
const labels = { 2: "two", 3: "three", 4: "four", 6: "six" } as const;
const icons = { 2: Columns2, 3: LayoutPanelLeft, 4: Grid2X2, 6: Rows2 };

async function detach(id: string) {
	const url = new URL(location.pathname, location.origin);
	url.searchParams.set("focusChat", id);
	const fail = () => toast(tr(M, "blocked"), "error");
	try {
		const label = `chat-${Array.from(new TextEncoder().encode(id), (n) => n.toString(16).padStart(2, "0")).join("")}`;
		if (!isDesktopShell()) {
			const popup = window.open(url.href, label, "popup,width=760,height=820");
			if (popup) popup.focus();
			else fail();
			return;
		}
		const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
		const existing = await WebviewWindow.getByLabel(label);
		if (existing) {
			await existing.show();
			await existing.unminimize();
			await existing.setFocus();
			return;
		}
		const child = new WebviewWindow(label, { url: `index.html${url.search}`, title: "Bambao", width: 760, height: 820, minWidth: 380, minHeight: 400, decorations: /Mac/.test(navigator.platform) });
		await child.once("tauri://error", fail);
	} catch { fail(); }
}

export function FocusActions({ id }: { id: string }) {
	const t = useT(M);
	const focus = useFocus();
	const on = focus.ids.includes(id);
	return <div className="flex items-center">
		<button type="button" title={t(on ? "remove" : "follow")} aria-pressed={on} className={button} onClick={() => focus.toggle(id)}><Star className={clsx("size-4", on && "fill-current text-ember-400")} /></button>
		{!detachedChat && <button type="button" title={t("pop")} className={button} onClick={() => void detach(id)}><ExternalLink className="size-4" /></button>}
	</div>;
}

export function FocusBar() {
	const t = useT(M);
	const { ids, page, size, update } = useFocus();
	const pages = Math.ceil(ids.length / size);
	return <div className="flex min-w-0 flex-1 items-center gap-1 text-xs" data-tauri-drag-region>
		<span className="min-w-0 flex-1 truncate text-sm font-semibold" data-tauri-drag-region>{t("panel")} <span className="text-ink-500">{ids.length}</span></span>
		{pages > 1 && <>
			<button type="button" className={button} title={t("prev")} onClick={() => update((s) => { s.page = (page + pages - 1) % pages; })}><ChevronLeft className="size-4" /></button>
			{page + 1}/{pages}
			<button type="button" className={button} title={t("next")} onClick={() => update((s) => { s.page = (page + 1) % pages; })}><ChevronRight className="size-4" /></button>
		</>}
		<div className="flex rounded-full bg-ink-800 p-0.5">{layouts.map((n) => {
			const Icon = icons[n];
			return <button type="button" key={n} title={t(labels[n])} aria-pressed={size === n} className="rounded-full px-2 py-1 text-ink-400 hover:text-ink-100 aria-pressed:bg-ink-950 aria-pressed:text-ink-100" onClick={() => update((s) => { s.size = n; s.page = 0; })}>
				{n === 6 ? <svg className="size-4" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="2"><rect x="2" y="4" width="20" height="16" rx="2" /><path d="M2 12h20M9 4v16M15 4v16" /></svg> : <Icon className="size-4" />}
			</button>;
		})}</div>
		<button type="button" className={`${button} flex items-center gap-1`} title={t("manage")} onClick={() => window.dispatchEvent(new Event(manageEvent))}><Plus className="size-4" /><span className="max-md:hidden">{t("manage")}</span></button>
	</div>;
}

function Manage({ close }: { close: () => void }) {
	const t = useT(M);
	const focus = useFocus();
	const sessions = useStore((s) => s.sessions);
	const projects = useStore((s) => s.workspaces);
	const [search, setSearch] = useState("");
	const dialog = useRef<HTMLDialogElement>(null);
	useEffect(() => { dialog.current?.showModal(); }, []);
	const options = new Map(focus.ids.map((id) => [id, { title: t("missing"), project: id }]));
	for (const s of sessions) {
		if (s.archived && !options.has(s.id)) continue;
		const project = projects.find((p) => p.id === s.workspaceId)?.name ?? "";
		options.set(s.id, { title: s.name || s.firstMessage?.slice(0, 80) || t("chat"), project });
	}
	const matches = [...options].filter(([, x]) => `${x.title} ${x.project}`.toLowerCase().includes(search.trim().toLowerCase()));
	return <dialog ref={dialog} onClose={close} className="m-auto w-96 max-w-[94vw] rounded-2xl border border-ink-700 bg-pop p-3 text-sm text-ink-200 shadow-xl backdrop:bg-black/40">
		<header className="flex items-center justify-between pl-2 font-semibold">{t("manage")}<button type="button" title={t("close")} className={button} onClick={close}><X className="size-4" /></button></header>
		<input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("search")} className="my-2 w-full rounded-lg bg-ink-850 px-3 py-2" />
		<div className="max-h-[55vh] overflow-auto">{!matches.length && <p className="p-3 text-ink-400">{t("empty")}</p>}{matches.map(([id, item]) => <button type="button" key={id} className="flex w-full items-center gap-2 rounded-lg p-2 hover:bg-ink-800" aria-pressed={focus.ids.includes(id)} onClick={() => focus.toggle(id)}>
			<span className="flex-1 truncate text-left">{item.title}</span><span className="max-w-28 truncate text-xs text-ink-400">{item.project}</span><Star className={clsx("size-4", focus.ids.includes(id) && "fill-current text-ember-400")} />
		</button>)}</div>
	</dialog>;
}

// Keep the main chat's active session untouched. Only visible tiles own a live subscription.
function usePreview(id: string, retry: number) {
	const client = useStore((s) => s.client);
	const conn = useStore((s) => s.conn);
	const [chat, setChat] = useState<ActiveSession | null>();
	useEffect(() => {
		setChat(undefined);
		if (!client || conn !== "open") return;
		let dead = false;
		let frame = 0;
		let next: ActiveSession | undefined;
		const release = client.preview(id);
		const off = client.onFrame((f) => {
			if (f.type !== "event" || f.sessionId !== id || !next) return;
			const event: SessionEvent = f.event;
			switch (event.type) {
				case "agent_start": case "agent_settled": case "message_start": case "message_update": case "message_end": case "messages_reset": case "session_info_changed": case "queue_update":
					next = reduce(next, event);
					if (!frame) frame = requestAnimationFrame(() => { frame = 0; setChat(next); });
			}
		});
		void client.rpc("session.open", { sessionId: id, tail: 40 }).then((snap) => {
			if (dead) {
				client.releaseUnused(id);
				return;
			}
			next = fromSnapshot(snap);
			setChat(next);
			const requests = snap.pendingUI.filter((r) => r.method === "permission");
			if (requests.length) useStore.setState((s) => ({ uiQueue: [...s.uiQueue, ...requests.filter((r) => !s.uiQueue.some((q) => q.request.id === r.id)).map((request) => ({ sessionId: id, request }))] }));
		}).catch(() => { if (!dead) setChat(null); });
		return () => { dead = true; cancelAnimationFrame(frame); off(); release(); };
	}, [client, conn, id, retry]);
	return chat;
}

function messageText(message: ChatMessage) {
	if (message.role !== "user" && message.role !== "assistant") return "";
	if (typeof message.content === "string") return message.content;
	return message.content.map((block) => block.type === "text" ? block.text : "").join("");
}

function Tile({ id, draftKey }: { id: string; draftKey: string }) {
	const t = useT(M);
	const [retry, setRetry] = useState(0);
	const chat = usePreview(id, retry);
	const summary = useStore((s) => s.sessions.find((item) => item.id === id));
	const project = useStore((s) => s.workspaces.find((p) => p.id === (chat?.workspaceId ?? summary?.workspaceId))?.name);
	const client = useStore((s) => s.client);
	const choice = useChoiceFor(id);
	const pending = useStore((s) => s.uiQueue.some((q) => q.sessionId === id));
	const [text, setText] = useState(() => sessionStorage.getItem(draftKey) ?? "");
	const [sending, setSending] = useState(false);
	const pinned = useRef(true);
	const scroll = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const el = scroll.current;
		if (el && pinned.current) el.scrollTop = el.scrollHeight;
	}, [chat, choice, pending]);
	const title = chat?.name || summary?.name || summary?.firstMessage || t("chat");
	const running = chat?.isStreaming ?? summary?.running;
	const status = choice || pending ? "waiting" : running ? "busy" : "done";
	async function send() {
		const value = text.trim();
		if (!client || !chat || !value || sending) return;
		setSending(true);
		try {
			if (choice) {
				if (!await submitChoice(client, choice.id, { reply: value })) throw new Error(t("failed"));
			} else {
				const result = await client.rpc("chat.prompt", { sessionId: id, text: value, delivery: running ? "followUp" : undefined });
				if (result.disposition !== "started") toast(t("queued"));
			}
			pinned.current = true;
			if (sessionStorage.getItem(draftKey) === text) sessionStorage.removeItem(draftKey);
			setText("");
		} catch (e) { toast(e instanceof Error ? e.message : t("failed"), "error"); }
		finally { setSending(false); }
	}
	return <article className="@container flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-[rgb(var(--hair)/0.1)] bg-ink-950">
		<header className="flex min-h-11 items-center gap-2 border-b border-[rgb(var(--hair)/0.09)] pr-2 pl-4">
			<button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-sm font-semibold hover:text-ember-400" onClick={() => void openSession(id)} title={`${t("more")} · ${title}`}><span className="truncate">{title}</span><span className="hidden truncate text-xs font-normal text-ink-400 @md:block">{project}</span></button>
			{chat && <span title={t(status)} className={clsx("flex shrink-0 items-center gap-1 text-xs", status === "waiting" ? "text-ember-400" : running ? "text-sky-400" : "text-moss-400")}>
				{status === "busy" ? <LoaderCircle className="size-3.5 animate-spin" /> : status === "done" ? <Check className="size-3.5" /> : "?"}<span className="hidden @sm:inline">{t(status)}</span>
			</span>}
			<FocusActions id={id} />
		</header>
		<div ref={scroll} onScroll={(e) => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48; }} className="min-h-0 flex-1 space-y-3 overflow-auto overscroll-contain px-4 py-3 text-sm leading-relaxed wrap-anywhere">
			{chat === undefined ? <LoaderCircle className="mx-auto size-4 animate-spin text-ink-400" /> : chat === null ? <button type="button" className={button} onClick={() => setRetry(retry + 1)}>{t("missing")} · {t("retry")}</button> : chat.messages.map((m, i) => {
				const body = messageText(m);
				const key = chat.messageOffset + i;
				if (m.role === "user") return <div key={key} className="ml-auto w-fit max-w-[88%] rounded-[18px] rounded-br-lg bg-ink-800 px-4 py-2 whitespace-pre-wrap text-ink-100">{body || t("noText")}</div>;
				if (m.role !== "assistant") return null;
				return <div key={key}>{body && <Markdown text={body} live={running && i === chat.messages.length - 1} />}{m.content.map((b, j) => b.type === "toolCall" && <div className="truncate text-xs text-ink-400" key={j}>› {b.name}</div>)}{m.errorMessage && <p className="text-rose-400">{m.errorMessage}</p>}</div>;
			})}
			{choice && <ChoicePanel key={choice.id} pending={choice} />}
			{pending && <PermissionBar forSession={id} />}
		</div>
		<form className="mx-3 mb-3 flex items-center gap-2 rounded-[22px] border border-ink-700 bg-pop py-1.5 pr-2 pl-4 focus-within:border-ember-400" onSubmit={(e) => { e.preventDefault(); void send(); }}>
			<input className="min-w-0 flex-1 bg-transparent text-sm outline-none" aria-label={`${t("reply")} ${title}`} placeholder={t("reply")} readOnly={sending} value={text} onChange={(e) => { setText(e.target.value); sessionStorage.setItem(draftKey, e.target.value); }} />
			<button type="submit" className="rounded-full bg-ember-500 p-1.5 text-white disabled:opacity-40" disabled={!chat || !text.trim() || sending} title={t("send")}><ArrowUp className="size-4" /></button>
		</form>
	</article>;
}

export function FocusPanel() {
	const t = useT(M);
	const { ids, size, page, key } = useFocus();
	const [manage, setManage] = useState(false);
	useChoiceWatch(useStore((s) => s.client));
	useEffect(() => {
		const show = () => setManage(true);
		window.addEventListener(manageEvent, show);
		return () => window.removeEventListener(manageEvent, show);
	}, []);
	return <div className="@container min-h-0 flex-1">
		<div className={clsx("grid h-full auto-rows-[22rem] gap-2.5 overflow-auto p-2.5 @2xl:grid-cols-2", size === 2 ? "@2xl:grid-rows-[minmax(17rem,1fr)]" : "@2xl:grid-rows-[repeat(2,minmax(17rem,1fr))]", size === 3 && "@2xl:grid-cols-[1.35fr_1fr] @2xl:[&>:first-child]:row-span-2", size === 6 && "@4xl:grid-cols-3")}>
			{Array.from({ length: size }, (_, i) => {
				const id = ids[page * size + i];
				return id ? <Tile key={`${key}:${id}`} id={id} draftKey={`${key}.draft.${id}`} /> : <button type="button" key={i} className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-ink-700 text-sm text-ink-400 hover:bg-ink-850" onClick={() => setManage(true)}><Plus className="size-5" />{t("add")}</button>;
			})}
		</div>
		{manage && <Manage close={() => setManage(false)} />}
	</div>;
}
