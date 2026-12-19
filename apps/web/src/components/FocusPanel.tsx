import clsx from "clsx";
import { ChevronLeft, ChevronRight, Columns2, Grid2X2, LayoutPanelLeft, PictureInPicture2, Plus, Rows2, Star, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { rememberChatOwner } from "../lib/remotes.ts";
import { isDesktopShell } from "../lib/backend.ts";
import { layouts, useFocus } from "../lib/focus.ts";
import { defineMessages, tr, useT } from "../lib/i18n.ts";
import { detachedChat, focusHost, type FocusFrame, openSession, toast, useStore } from "../lib/store.ts";
import { useCenter } from "../lib/center.ts";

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
	if (focusHost) return focusHost.detach(id);
	try {
		rememberChatOwner(id);
		if (isDesktopShell()) {
			const { invoke } = await import("@tauri-apps/api/core");
			await invoke("open_chat_window", { sessionId: id });
			return;
		}
		const url = new URL(location.href);
		url.search = new URLSearchParams({ focusChat: id }).toString();
		url.hash = "";
		const popup = window.open(url.href, `chat-${encodeURIComponent(id)}`, "popup,width=900,height=820");
		if (popup) popup.focus();
		else toast(tr(M, "blocked"), "error");
	} catch (err) {
		toast(`${tr(M, "blocked")} ${String(err)}`, "error");
	}
}

export function FocusActions({ id }: { id: string }) {
	const t = useT(M);
	const focus = useFocus();
	const on = focus.ids.includes(id);
	return <div className="flex items-center">
		<button type="button" title={t(on ? "remove" : "follow")} aria-pressed={on} className={button} onClick={() => focus.toggle(id)}><Star className={clsx("size-4", on && "fill-current text-ember-400")} /></button>
		{(!detachedChat || focusHost) && <button type="button" title={t("pop")} className={button} onClick={() => void detach(id)}><PictureInPicture2 className="size-4" /></button>}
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

// Each same-origin frame runs the normal chat with its own module state and portal roots.
// The host owns the socket and supplies the bridge directly, never in the URL.
function mountTile(frame: FocusFrame | null) {
	if (!frame) return;
	frame.focusHost = { store: useStore, center: useCenter, open: openSession, detach };
	return () => {
		frame.focusHost?.unmount?.();
		delete frame.focusHost;
	};
}

function Tile({ id }: { id: string }) {
	const t = useT(M);
	const name = useStore((s) => s.sessions.find((item) => item.id === id)?.name);
	return <iframe
		ref={mountTile}
		title={name || t("chat")}
		src={`?focusChat=${encodeURIComponent(id)}&tile=1`}
		className="h-full min-h-0 w-full min-w-0 rounded-2xl border border-[rgb(var(--hair)/0.1)] bg-ink-950"
	/>;
}

export function FocusPanel() {
	const t = useT(M);
	const { ids, size, page, key } = useFocus();
	const [manage, setManage] = useState(false);

	useEffect(() => {
		const show = () => setManage(true);
		window.addEventListener(manageEvent, show);
		return () => window.removeEventListener(manageEvent, show);
	}, []);
	return <div className="@container min-h-0 flex-1">
		<div className={clsx("grid h-full auto-rows-[22rem] gap-2.5 overflow-auto p-2.5 @2xl:grid-cols-2", size === 2 ? "@2xl:grid-rows-[minmax(17rem,1fr)]" : "@2xl:grid-rows-[repeat(2,minmax(21rem,1fr))]", size === 3 && "@2xl:grid-cols-[1.35fr_1fr] @2xl:[&>:first-child]:row-span-2", size === 6 && "@4xl:grid-cols-3")}>
			{Array.from({ length: size }, (_, i) => {
				const id = ids[page * size + i];
				return id ? <Tile key={`${key}:${id}`} id={id} /> : <button type="button" key={i} className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-ink-700 text-sm text-ink-400 hover:bg-ink-850" onClick={() => setManage(true)}><Plus className="size-5" />{t("add")}</button>;
			})}
		</div>
		{manage && <Manage close={() => setManage(false)} />}
	</div>;
}
