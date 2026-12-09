import clsx from "clsx";
import { ChevronRight, File, Folder, FolderOpen, LoaderCircle, RefreshCw, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { FolderListing } from "@bambao/protocol";
import { buildMarks, type FolderMarks, joinPath, relativeTo } from "../lib/folderMarks.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { useChangedFiles } from "../lib/sessionChanges.ts";
import { openFile, pluginCall, useStore } from "../lib/store.ts";
import { FolderResults, type ResultRow } from "./FolderResults.tsx";
import { Collapse } from "./ui.tsx";

const M = defineMessages({
	zh: {
		refresh: "刷新",
		empty: "空文件夹",
		truncated: "条目过多，只显示前 2000 项",
		failed: "无法读取文件夹",
		placeholder: "筛选文件，或输入 ? 搜索内容",
		clear: "清除",
		onlyChanged: "只看改动",
		pick: "选一个文件查看内容",
		legendM: "已修改",
		legendA: "新增",
		legendDir: "含改动",
	},
	en: {
		refresh: "Refresh",
		empty: "Empty folder",
		truncated: "Too many entries: showing the first 2000",
		failed: "Cannot read folder",
		placeholder: "Filter files, or type ? to search contents",
		clear: "Clear",
		onlyChanged: "Changed only",
		pick: "Pick a file to view it",
		legendM: "Modified",
		legendA: "Added",
		legendDir: "Has changes",
	},
});

type Listings = Record<string, FolderListing | "error">;
interface Picked {
	path: string;
	line?: number;
}

const NO_MARKS: FolderMarks = { files: new Map(), dirs: new Set() };
const LETTER: Record<string, string> = { M: "text-ember-300", A: "text-moss-400", D: "text-rose-400", T: "text-sky-400" };

/** Git state at the end of a row: a letter on a changed file, a dot on a folder that holds one. */
function Mark({ status, dir }: { status?: string; dir?: boolean }) {
	if (dir) return <span className="mr-1 size-1.5 shrink-0 rounded-full bg-ember-400/80" aria-hidden />;
	if (!status) return null;
	return <span className={clsx("mr-1 w-3 shrink-0 text-center font-mono text-[11px] font-semibold", LETTER[status] ?? "text-ink-400")}>{status}</span>;
}

/**
 * Lazy file tree rooted at the session's folder, with git marks, a filter (a leading `?` searches file contents) and a
 * "changed only" list. With `preview` the chosen file shows beside the tree instead of opening in a tab of its own.
 */
export function FolderView({ cwd, onOpenFile, preview }: { cwd: string; onOpenFile?: () => void; preview?: (path: string, line?: number) => React.ReactNode }) {
	const t = useT(M);
	const [listings, setListings] = useState<Listings>({});
	const [open, setOpen] = useState<Set<string>>(new Set());
	const [loading, setLoading] = useState<Set<string>>(new Set());
	const [picked, setPicked] = useState<Picked | null>(null);
	const [query, setQuery] = useState("");
	const [onlyChanged, setOnlyChanged] = useState(false);
	const streaming = useStore((s) => s.session?.isStreaming ?? false);
	// The files this chat changed (the same list as the changes tab, so a worktree chat works too).
	const changed = useChangedFiles((s) => s.files);
	const marks = useMemo(() => buildMarks(changed), [changed]);

	const load = useCallback(
		async (path: string) => {
			setLoading((l) => new Set(l).add(path));
			const res = await pluginCall<FolderListing>("folder", "list", { path, cwd }).catch(() => undefined);
			setListings((l) => ({ ...l, [path]: res ?? "error" }));
			setLoading((l) => {
				const n = new Set(l);
				n.delete(path);
				return n;
			});
		},
		[cwd],
	);

	const reload = useCallback(() => {
		// Refresh the root and every expanded folder.
		for (const p of ["", ...open]) void load(p);
	}, [load, open]);

	useEffect(() => {
		void load("");
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [load]);

	// The agent may have created or removed files during its turn.
	useEffect(() => {
		if (!streaming) reload();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [streaming]);

	const toggle = (path: string) => {
		const next = new Set(open);
		if (next.has(path)) next.delete(path);
		else {
			next.add(path);
			if (!listings[path]) void load(path);
		}
		setOpen(next);
	};

	const root = listings[""];
	const rootPath = typeof root === "object" ? root.path : cwd;
	const relOf = (abs: string) => relativeTo(rootPath, abs);
	const statusOf = (abs: string) => {
		const rel = relOf(abs);
		return rel === null ? undefined : marks.files.get(rel);
	};
	const dirHasChanges = (abs: string) => {
		const rel = relOf(abs);
		return rel !== null && marks.dirs.has(rel);
	};

	const select = (path: string, line?: number) => {
		if (preview) setPicked({ path, line });
		else {
			openFile(path, cwd, line);
			onOpenFile?.();
		}
	};

	const render = (path: string, depth: number): React.ReactNode => {
		const l = listings[path];
		if (!l) return loading.has(path) ? <Row depth={depth}><LoaderCircle className="size-3.5 animate-spin text-ink-500" /></Row> : null;
		if (l === "error") return <p className="px-3 py-1 text-xs text-ink-500" style={{ paddingLeft: 12 + depth * 14 }}>{t("failed")}</p>;
		if (!l.entries.length) return <p className="px-3 py-1 text-xs text-ink-500" style={{ paddingLeft: 12 + depth * 14 }}>{t("empty")}</p>;
		return (
			<>
				{l.entries.map((e) =>
					e.dir ? (
						<div key={e.path}>
							<button type="button" onClick={() => toggle(e.path)} className="flex w-full items-center gap-1.5 rounded px-2 py-[3px] text-left text-sm text-ink-200 hover:bg-ink-800" style={{ paddingLeft: 8 + depth * 14 }}>
								<ChevronRight className={clsx("size-3 shrink-0 text-ink-500 transition-transform", open.has(e.path) && "rotate-90")} />
								{open.has(e.path) ? <FolderOpen className="size-3.5 shrink-0 text-ember-400" /> : <Folder className="size-3.5 shrink-0 text-ember-400" />}
								<span className="min-w-0 flex-1 truncate">{e.name}</span>
								<Mark dir={dirHasChanges(e.path)} />
							</button>
							<Collapse open={open.has(e.path)}>{render(e.path, depth + 1)}</Collapse>
						</div>
					) : (
						<div key={e.path} className={clsx("group flex w-full items-center rounded hover:bg-ink-800 hover:text-ink-100", picked?.path === e.path ? "bg-ink-800 text-ink-100" : "text-ink-300")}>
							<button type="button" onClick={() => select(e.path)} className="flex min-w-0 flex-1 items-center gap-1.5 py-[3px] pr-1 text-left text-sm max-md:py-2" style={{ paddingLeft: 8 + depth * 14 + 16 }} title={e.path}>
								<File className="size-3.5 shrink-0 text-ink-500" />
								<span className="min-w-0 flex-1 truncate">{e.name}</span>
								<Mark status={statusOf(e.path)} />
							</button>
						</div>
					),
				)}
				{l.truncated && <p className="px-3 py-1 text-xs text-ink-500">{t("truncated")}</p>}
			</>
		);
	};

	// What replaces the tree: changed files, filter hits or content hits.
	const q = query.trim();
	const searching = q !== "" || onlyChanged;
	const changedRows: ResultRow[] = useMemo(
		() => changed.map((f) => ({ key: f.path, path: joinPath(rootPath, f.path), status: f.status })),
		[changed, rootPath],
	);

	return (
		<div className="flex h-full">
			{preview && (
				<section className="min-w-0 flex-1 border-r hairline">
					{picked ? (
						<div key={`${picked.path}:${picked.line ?? ""}`} className="h-full">
							{preview(picked.path, picked.line)}
						</div>
					) : (
						<p className="grid h-full place-items-center p-6 text-sm text-ink-500">{t("pick")}</p>
					)}
				</section>
			)}
			<div className={clsx("flex min-w-0 flex-col", preview ? "w-60 shrink-0 max-lg:w-52" : "w-full")}>
				<div className="shrink-0 space-y-1.5 border-b hairline px-2 py-2">
					<div className="flex items-center gap-1.5">
						<label className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-ink-850 px-2 py-1 text-ink-500 focus-within:bg-ink-800">
							<Search className="size-3.5 shrink-0" />
							<input
								value={query}
								onChange={(e) => setQuery(e.target.value)}
								placeholder={t("placeholder")}
								spellCheck={false}
								className="min-w-0 flex-1 bg-transparent text-xs text-ink-100 outline-none placeholder:text-ink-600"
							/>
							{query && (
								<button type="button" onClick={() => setQuery("")} className="grid size-4 place-items-center rounded text-ink-400 hover:text-ink-100" title={t("clear")} aria-label={t("clear")}>
									<X className="size-3" />
								</button>
							)}
						</label>
						<button type="button" onClick={reload} className="grid size-6 shrink-0 place-items-center rounded text-ink-400 hover:bg-ink-800 hover:text-ink-100" title={t("refresh")}>
							<RefreshCw className={clsx("size-3.5", loading.size > 0 && "animate-spin")} />
						</button>
					</div>
					{changed.length > 0 && (
						<button
							type="button"
							onClick={() => setOnlyChanged(!onlyChanged)}
							aria-pressed={onlyChanged}
							className={clsx("inline-flex items-center gap-1.5 rounded-full border hairline px-2 py-0.5 text-xs", onlyChanged ? "bg-ink-800 text-ink-100" : "text-ink-400 hover:text-ink-100")}
						>
							<span className="size-1.5 rounded-full bg-ember-400/80" />
							{t("onlyChanged")}
							<span className="font-mono text-ink-500">{changed.length}</span>
						</button>
					)}
				</div>
				<div className="min-h-0 flex-1 overflow-auto py-1">
					{searching ? (
						<FolderResults query={q} root={rootPath} cwd={cwd} changedRows={onlyChanged ? changedRows : null} selected={picked?.path} statusOf={statusOf} onPick={select} />
					) : (
						render("", 0)
					)}
				</div>
				{changed.length > 0 && (
					<div className="flex shrink-0 flex-wrap items-center gap-x-3 border-t hairline px-3 py-1.5 text-[11px] text-ink-500">
						<span><span className="font-mono font-semibold text-ember-300">M</span> {t("legendM")}</span>
						<span><span className="font-mono font-semibold text-moss-400">A</span> {t("legendA")}</span>
						<span className="inline-flex items-center gap-1"><span className="size-1.5 rounded-full bg-ember-400/80" />{t("legendDir")}</span>
					</div>
				)}
			</div>
		</div>
	);
}

function Row({ depth, children }: { depth: number; children: React.ReactNode }) {
	return (
		<div className="px-3 py-1" style={{ paddingLeft: 12 + depth * 14 }}>
			{children}
		</div>
	);
}
