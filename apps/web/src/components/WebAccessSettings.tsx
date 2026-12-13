import clsx from "clsx";
import { Copy, Folder, LoaderCircle, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { WebAccessPatch, WebAccessView } from "@bambao/protocol";
import { copyToClipboard } from "../lib/clipboard.ts";
import { localizeError } from "../lib/errors.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { toast, useStore } from "../lib/store.ts";
import { connectorUrl } from "../lib/webAccess.ts";
import { FolderPicker } from "./FolderPicker.tsx";
import { Button } from "./ui.tsx";

const M = defineMessages({
	zh: {
		title: "网页接入（ChatGPT）",
		hint: "让 ChatGPT 网页里的模型读写你选定的文件夹、执行命令，用的是 ChatGPT 网页自己的额度。",
		workspace: "工作区",
		choose: "选择",
		change: "更换",
		noWorkspace: "选择一个文件夹",
		address: "填到 ChatGPT 的地址",
		copy: "复制",
		copied: "已复制",
		step1: "ChatGPT 左侧进入「插件」，点 + 新建 MCP 插件",
		step2: "连接粘贴上面的地址，身份验证选「无身份验证」",
		step3: "新建对话并启用该插件，让它列出你的文件试试",
		warn: "这个地址等于本机的操作权限，只填给你自己的 ChatGPT。泄露后请立即重置。",
		reset: "重置地址",
		resetHint: "重置后旧地址立刻失效",
		resetDone: "已重置，旧地址已失效",
		needTunnel: "ChatGPT 访问不到本机。请先开启上面的「一键公网地址」。",
		recent: "最近调用",
		needWorkspace: "请先选择工作区",
		on: "已开启",
		off: "未开启",
	},
	en: {
		title: "Web access (ChatGPT)",
		hint: "Lets the model in the ChatGPT web page read and write the folder you choose and run commands, using the web page's own quota.",
		workspace: "Workspace",
		choose: "Choose",
		change: "Change",
		noWorkspace: "Choose a folder",
		address: "Address for ChatGPT",
		copy: "Copy",
		copied: "Copied",
		step1: "In ChatGPT, open Plugins and press + to add an MCP plugin",
		step2: "Paste the address above as the connection and choose No authentication",
		step3: "Start a new chat with the plugin enabled and ask it to list your files",
		warn: "This address grants access to your machine's tools. Give it only to your own ChatGPT, and reset it if it leaks.",
		reset: "Reset address",
		resetHint: "The old address stops working at once",
		resetDone: "Reset; the old address no longer works",
		needTunnel: "ChatGPT cannot reach this machine. Turn on the public address above first.",
		recent: "Recent calls",
		needWorkspace: "Choose a workspace first",
		on: "On",
		off: "Off",
	},
});

const POLL_MS = 3000;

export function WebAccessSettings() {
	const t = useT(M);
	const [view, setView] = useState<WebAccessView | null>(null);
	const [busy, setBusy] = useState(false);
	const [picking, setPicking] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		const client = useStore.getState().client;
		if (!client) return;
		try {
			setView(await client.rpc("webAccess.get", {}));
		} catch (err) {
			setError(localizeError(err instanceof Error ? err.message : String(err)));
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	// Recent calls and the tunnel address change on their own while the page is open.
	const enabled = view?.enabled === true;
	useEffect(() => {
		if (!enabled) return;
		const id = setInterval(() => void load(), POLL_MS);
		return () => clearInterval(id);
	}, [enabled, load]);

	const apply = async (patch: WebAccessPatch, done?: string) => {
		const client = useStore.getState().client;
		if (!client) return;
		setBusy(true);
		setError(null);
		try {
			setView(await client.rpc("webAccess.set", patch));
			if (done) toast(done);
		} catch (err) {
			const msg = localizeError(err instanceof Error ? err.message : String(err));
			setError(msg);
			toast(msg, "error");
		} finally {
			setBusy(false);
		}
	};

	const copy = (text: string) => copyToClipboard(text).then(() => toast(t("copied")), () => undefined);

	if (!view) {
		return error ? <p className="text-sm text-rose-400">{error}</p> : <LoaderCircle className="size-5 animate-spin text-ink-500" />;
	}

	const hasWorkspace = view.cwd !== "";
	const reachable = Boolean(view.tunnelUrl);

	return (
		<section className="space-y-3 rounded-2xl border hairline bg-ink-900/40 p-5">
			<div className="flex items-start gap-3">
				<div className="min-w-0 flex-1">
					<h3 className="text-sm font-medium text-ink-100">{t("title")}</h3>
					<p className="mt-1 text-xs leading-relaxed text-ink-400">{t("hint")}</p>
				</div>
				<button
					type="button"
					role="switch"
					aria-checked={view.enabled}
					aria-label={t("title")}
					title={!hasWorkspace ? t("needWorkspace") : undefined}
					disabled={busy || (!view.enabled && !hasWorkspace)}
					onClick={() => void apply({ enabled: !view.enabled })}
					className={clsx("relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50", view.enabled ? "bg-ember-500" : "bg-ink-700")}
				>
					<span className={clsx("absolute top-0.5 left-0.5 size-5 rounded-full bg-white transition-transform", view.enabled && "translate-x-5")} />
				</button>
			</div>

			<div className="space-y-1.5">
				<div className="text-xs text-ink-400">{t("workspace")}</div>
				<div className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-950 px-3 py-1.5 text-sm">
					<Folder className="size-4 shrink-0 text-ink-400" />
					<span className={clsx("min-w-0 flex-1 truncate", hasWorkspace ? "font-mono text-ink-200" : "text-ink-500")}>{hasWorkspace ? view.cwd : t("noWorkspace")}</span>
					<Button variant="outline" className="!px-2.5 !py-0.5 text-xs" disabled={busy} onClick={() => setPicking(true)}>
						{hasWorkspace ? t("change") : t("choose")}
					</Button>
				</div>
			</div>

			{error && <p className="text-xs break-words text-rose-400">{error}</p>}

			{view.enabled && !reachable && (
				<p className="flex items-start gap-2 rounded-xl border border-ember-400/25 bg-ember-400/10 px-3 py-2.5 text-xs leading-relaxed text-ember-200">
					<TriangleAlert className="mt-0.5 size-4 shrink-0" />
					{t("needTunnel")}
				</p>
			)}

			{view.enabled && reachable && (
				<>
					<div className="space-y-1.5">
						<div className="text-xs text-ink-400">{t("address")}</div>
						<div className="flex items-center gap-2 rounded-lg bg-ink-950 px-3 py-1.5 font-mono text-xs text-ink-200">
							<span className="min-w-0 flex-1 truncate">{connectorUrl(view, true)}</span>
							<button type="button" onClick={() => void copy(connectorUrl(view))} className="inline-flex items-center gap-1 rounded-md bg-ember-500 px-2 py-0.5 font-sans text-xs text-white hover:bg-ember-400" title={t("copy")} aria-label={t("copy")}>
								<Copy className="size-3" />
								{t("copy")}
							</button>
						</div>
					</div>
					<ol className="space-y-1.5 text-xs text-ink-300">
						{(["step1", "step2", "step3"] as const).map((k, i) => (
							<li key={k} className="flex items-start gap-2">
								<span className="mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-full border border-ink-600 text-[11px] text-ink-400">{i + 1}</span>
								{t(k)}
							</li>
						))}
					</ol>
					<p className="flex items-start gap-2 rounded-xl border border-ember-400/25 bg-ember-400/10 px-3 py-2.5 text-xs leading-relaxed text-ember-200">
						<TriangleAlert className="mt-0.5 size-4 shrink-0" />
						{t("warn")}
					</p>
				</>
			)}

			{view.enabled && (
				<div className="flex items-center gap-3">
					<Button variant="outline" disabled={busy} onClick={() => void apply({ resetToken: true }, t("resetDone"))}>
						{t("reset")}
					</Button>
					<span className="text-xs text-ink-400">{t("resetHint")}</span>
				</div>
			)}

			{view.enabled && view.recent.length > 0 && (
				<div className="space-y-1.5">
					<div className="text-xs text-ink-400">{t("recent")}</div>
					<ul className="overflow-hidden rounded-lg border hairline">
						{view.recent.slice(0, 8).map((c) => (
							<li key={`${c.at}-${c.name}-${c.target}`} className="flex items-baseline gap-3 border-b hairline px-3 py-1.5 font-mono text-xs last:border-b-0">
								<span className="min-w-[4.5rem] shrink-0 text-ink-100">{c.name}</span>
								<span className={clsx("min-w-0 flex-1 truncate", c.ok ? "text-ink-400" : "text-ember-300")} title={c.error ?? c.target}>
									{c.ok ? c.target : (c.error ?? c.target)}
								</span>
								<span className="shrink-0 text-ink-500">{c.durationMs} ms</span>
							</li>
						))}
					</ul>
				</div>
			)}

			{picking && (
				<FolderPicker
					onClose={() => setPicking(false)}
					onPick={(path) => {
						setPicking(false);
						void apply({ cwd: path });
					}}
				/>
			)}
		</section>
	);
}
