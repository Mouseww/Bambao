import clsx from "clsx";
import { File, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { baseName, joinPath, relativeTo } from "../lib/folderMarks.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { pluginCall } from "../lib/store.ts";

const M = defineMessages({
	zh: { grepHint: "输入 ? 后接关键词，在文件内容里搜索", none: "没有找到「{q}」", noneChanged: "没有名称包含「{q}」的改动文件", matches: "{n} 处匹配", moreHint: "想搜文件内容，在前面加 ?" },
	en: { grepHint: "Type ? and a keyword to search file contents", none: 'Nothing found for "{q}"', noneChanged: 'No changed file matches "{q}"', matches: "{n} matches", moreHint: "To search contents, start with ?" },
});

export interface ResultRow {
	key: string;
	/** Absolute path, as the tree and the viewer use. */
	path: string;
	status?: string;
	line?: number;
	/** The matching line of a content hit. */
	text?: string;
}

const LETTER: Record<string, string> = { M: "text-ember-300", A: "text-moss-400", D: "text-rose-400", T: "text-sky-400" };
const dirName = (rel: string) => (rel.lastIndexOf("/") > 0 ? rel.slice(0, rel.lastIndexOf("/")) : "");

interface Props {
	/** The trimmed filter text; a leading `?` means "search inside files". */
	query: string;
	root: string;
	cwd: string;
	/** Set while "changed only" is on: the rows to list (filtered by the query here). */
	changedRows: ResultRow[] | null;
	selected?: string;
	statusOf: (abs: string) => string | undefined;
	onPick: (path: string, line?: number) => void;
}

/** The file tree's flat lists: files by name, lines by content, or just the changed files. */
export function FolderResults({ query, root, cwd, changedRows, selected, statusOf, onPick }: Props) {
	const t = useT(M);
	const grep = query.startsWith("?");
	const needle = (grep ? query.slice(1) : query).trim();
	const [rows, setRows] = useState<ResultRow[]>([]);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		// "Changed only" without a content search is a plain list; nothing to fetch.
		if (changedRows && !grep) return;
		if (!needle) {
			setRows([]);
			return;
		}
		let live = true;
		// The list of the previous keystroke would read as this query's answer while the new one loads.
		setRows([]);
		setBusy(true);
		const timer = setTimeout(() => {
			void (async () => {
				let next: ResultRow[];
				if (grep) {
					const res = await pluginCall<{ hits: { path: string; line: number; text: string }[] }>("folder", "grep", { query: needle, cwd }).catch(() => undefined);
					next = (res?.hits ?? []).map((h) => ({ key: `${h.path}:${h.line}`, path: joinPath(root, h.path), line: h.line, text: h.text }));
				} else {
					const res = await pluginCall<{ items: { path: string; dir: boolean }[] }>("folder", "search", { query: needle, cwd, limit: 100 }).catch(() => undefined);
					next = (res?.items ?? []).filter((i) => !i.dir).map((i) => ({ key: i.path, path: joinPath(root, i.path) }));
				}
				if (!live) return;
				setRows(next);
				setBusy(false);
			})();
		}, 200);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [needle, grep, cwd, root, changedRows]);

	if (grep && !needle) return <p className="px-3 py-6 text-center text-xs text-ink-500">{t("grepHint")}</p>;

	const lower = needle.toLowerCase();
	const shown: ResultRow[] = changedRows && !grep ? changedRows.filter((r) => !needle || r.path.toLowerCase().includes(lower)) : rows;
	if (busy && shown.length === 0) return <LoaderCircle className="m-3 size-4 animate-spin text-ink-500" />;
	if (shown.length === 0)
		return (
			<p className="px-3 py-6 text-center text-xs text-ink-500">
				{t(changedRows && !grep ? "noneChanged" : "none", { q: needle })}
				{!grep && <span className="mt-1 block text-ink-600">{t("moreHint")}</span>}
			</p>
		);

	return (
		<div>
			{grep && <p className="px-3 pb-1 text-xs text-ink-500">{t("matches", { n: shown.length })}</p>}
			{shown.map((r) => {
				const status = r.status ?? statusOf(r.path);
				const dir = dirName(relativeTo(root, r.path) ?? "");
				return (
					<button
						key={r.key}
						type="button"
						onClick={() => onPick(r.path, r.line)}
						title={r.path}
						className={clsx("flex w-full flex-col rounded px-2 py-1 text-left hover:bg-ink-800", selected === r.path && "bg-ink-800")}
					>
						<span className="flex w-full items-center gap-1.5 text-sm text-ink-200">
							<File className="size-3.5 shrink-0 text-ink-500" />
							<span className="min-w-0 truncate">{baseName(r.path)}</span>
							<span className="min-w-0 flex-1 truncate text-xs text-ink-500">{dir}</span>
							{status && <span className={clsx("w-3 shrink-0 text-center font-mono text-[11px] font-semibold", LETTER[status] ?? "text-ink-400")}>{status}</span>}
						</span>
						{r.text !== undefined && (
							<span className="ml-5 truncate font-mono text-xs text-ink-400">
								<span className="mr-1.5 text-ink-600">{r.line}</span>
								{r.text}
							</span>
						)}
					</button>
				);
			})}
		</div>
	);
}
