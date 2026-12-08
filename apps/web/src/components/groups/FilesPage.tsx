import clsx from "clsx";
import { FileText, FolderOpen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { relativeTime, useT } from "../../lib/i18n.ts";
import { usePrefs } from "../../lib/prefs.ts";
import { call, openFile } from "../../lib/store.ts";
import { Markdown } from "../Markdown.tsx";
import { Button } from "../ui.tsx";
import { type Bot, botById, type GroupFile, groupsApi } from "./api.ts";
import { BotTile } from "./BotTile.tsx";
import { C } from "./copy.ts";
import { P } from "./copy-polish.ts";

/** While members are working the folder is re-read this often, so new files show up without a click. */
const POLL_MS = 4000;

const seenKey = (groupId: string) => `bambao.group.filesSeen.${groupId}`;

/** When the files tab of this group was last looked at (ms), so files changed since then can be marked. */
export function filesSeenAt(groupId: string): number {
	return Number(localStorage.getItem(seenKey(groupId))) || 0;
}

function markFilesSeen(groupId: string): void {
	localStorage.setItem(seenKey(groupId), String(Date.now()));
}

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

interface FilesPageProps {
	groupId: string;
	dir: string;
	bots: Bot[];
	/** Changes whenever the conversation moves on, so the folder is read again. */
	refreshKey: string;
	/** Members are working right now: keep looking. */
	live: boolean;
}

/** The group folder as a table, newest first: who changed what and when, with files changed since the last visit marked. */
export function FilesPage({ groupId, dir, bots, refreshKey, live }: FilesPageProps) {
	const c = useT(C);
	const p = useT(P);
	const lang = usePrefs((s) => s.lang);
	const [files, setFiles] = useState<GroupFile[] | "error" | null>(null);
	const [readme, setReadme] = useState("");
	// Read once when the tab opens: files newer than this are marked for the whole visit.
	const seenBefore = useRef(filesSeenAt(groupId));

	useEffect(() => {
		markFilesSeen(groupId);
		return () => markFilesSeen(groupId);
	}, [groupId]);

	useEffect(() => {
		let alive = true;
		const load = async () => {
			const [r, md] = await Promise.all([groupsApi.files(groupId), groupsApi.readme(groupId)]);
			if (!alive) return;
			setFiles(r?.files ?? "error");
			setReadme(md?.text ?? "");
		};
		void load();
		const timer = live ? setInterval(() => void load(), POLL_MS) : undefined;
		return () => {
			alive = false;
			if (timer) clearInterval(timer);
		};
	}, [groupId, refreshKey, live]);

	const base = dir.replace(/[\\/]+$/, "");
	return (
		<div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
			<div className="mx-auto max-w-4xl space-y-4">
				<div className="flex items-center gap-2 text-xs text-ink-500">
					<span className="size-1.5 rounded-full bg-moss-400" />
					<span className="flex-1">{p("filesLive")}</span>
					<Button variant="ghost" onClick={() => void call((cl) => cl.rpc("system.openIn", { app: "files", path: dir }))}>
						<FolderOpen className="size-3.5" />
						{c("openFiles")}
					</Button>
				</div>
				{files === "error" && <p className="text-sm text-rose-400">{p("filesFailed")}</p>}
				{Array.isArray(files) && files.length === 0 && <p className="rounded-xl border border-dashed border-ink-700 px-4 py-3 text-sm text-ink-500">{p("filesEmpty")}</p>}
				{Array.isArray(files) && files.length > 0 && (
					<div className="overflow-hidden rounded-xl border border-[rgb(var(--hair)/0.1)] text-sm">
						<div className="grid grid-cols-[1fr_8rem_7rem_5rem] gap-3 bg-ink-900 px-4 py-2 text-xs text-ink-500 max-sm:grid-cols-[1fr_5rem]">
							<span>{p("colName")}</span>
							<span className="max-sm:hidden">{p("colBy")}</span>
							<span>{p("colTime")}</span>
							<span className="text-right max-sm:hidden">{p("colSize")}</span>
						</div>
						{files.map((f) => {
							const fresh = seenBefore.current > 0 && f.mtime > seenBefore.current;
							const bot = f.by ? botById(bots, f.by) : undefined;
							return (
								<button
									key={f.path}
									type="button"
									onClick={() => openFile(`${base}/${f.path}`, dir)}
									title={f.path}
									className={clsx("grid w-full grid-cols-[1fr_8rem_7rem_5rem] items-center gap-3 border-t border-[rgb(var(--hair)/0.06)] px-4 py-2 text-left hover:bg-[rgb(var(--hair)/0.04)] max-sm:grid-cols-[1fr_5rem]", fresh && "bg-ember-500/5")}
								>
									<span className="flex min-w-0 items-center gap-2">
										<FileText className="size-4 shrink-0 text-ink-500" />
										<span className="truncate text-ink-100">{f.path}</span>
										{fresh && <span className="shrink-0 rounded-full bg-ember-500/12 px-1.5 text-xs leading-[18px] text-ember-300">{p("fileNew")}</span>}
									</span>
									<span className="flex min-w-0 items-center gap-1.5 text-xs text-ink-400 max-sm:hidden">
										{bot && <BotTile bot={bot} size="xs" badge={false} />}
										<span className="truncate">{bot?.name ?? ""}</span>
									</span>
									<span className="text-xs text-ink-500">{relativeTime(new Date(f.mtime).toISOString(), lang)}</span>
									<span className="text-right text-xs text-ink-500 max-sm:hidden">{size(f.size)}</span>
								</button>
							);
						})}
					</div>
				)}
				{readme && (
					<div className="rounded-[14px] border border-[rgb(var(--hair)/0.12)] bg-ink-900 px-5 py-4 text-base text-ink-200">
						<Markdown text={readme} />
					</div>
				)}
			</div>
		</div>
	);
}
