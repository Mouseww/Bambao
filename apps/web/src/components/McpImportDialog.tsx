import clsx from "clsx";
import { useEffect, useMemo, useState } from "react";
import type { McpImportCandidate } from "@bambao/protocol";
import { defineMessages, useT } from "../lib/i18n.ts";
import { candidateKey, importedToast, initialSelection } from "../lib/mcpImport.ts";
import { pluginCall, toast } from "../lib/store.ts";
import { Badge, Button, Dialog } from "./ui.tsx";

const M = defineMessages({
	zh: {
		title: "导入 MCP 服务器",
		intro: "在本机找到下列工具里已配置的服务器，勾选要导入的。",
		exists: "已存在",
		footer: "导入后由 Bambao 统一管理，所有 Agent 都能用。",
		cancel: "取消",
		importN: "导入 {n} 个",
		loading: "正在查找…",
		none: "没有在本机找到其他工具配置的 MCP 服务器。",
		imported: "已导入 {n} 个 MCP 服务器",
		importedSkipped: "已导入 {n} 个，跳过 {m} 个（同名已存在）",
	},
	en: {
		title: "Import MCP servers",
		intro: "These servers are configured in other tools on this machine. Check the ones to import.",
		exists: "Exists",
		footer: "Once imported, Bambao manages them and every agent can use them.",
		cancel: "Cancel",
		importN: "Import {n}",
		loading: "Looking…",
		none: "No MCP servers configured in other tools were found on this machine.",
		imported: "Imported {n} MCP servers",
		importedSkipped: "Imported {n}, skipped {m} (a server with that name already exists)",
	},
});

const SOURCE_LABEL: Record<McpImportCandidate["source"], string> = {
	"claude-code": "Claude Code",
	"claude-project": "Claude Code",
	codex: "Codex",
	opencode: "OpenCode",
	pi: "PI",
};

interface Group {
	key: string;
	label: string;
	path: string;
	items: McpImportCandidate[];
}

export { candidateKey };

/** One group per source file, in scan order. */
export function groupCandidates(list: readonly McpImportCandidate[]): Group[] {
	return list.reduce<Group[]>((groups, c) => {
		const key = `${c.source}\n${c.sourcePath}`;
		const at = groups.findIndex((g) => g.key === key);
		if (at < 0) return [...groups, { key, label: SOURCE_LABEL[c.source], path: c.sourcePath, items: [c] }];
		return groups.map((g, i) => (i === at ? { ...g, items: [...g.items, c] } : g));
	}, []);
}


export function McpImportDialog({ onClose, onImported }: { onClose: () => void; onImported: () => Promise<void> }) {
	const t = useT(M);
	const [list, setList] = useState<McpImportCandidate[] | null>(null);
	const [selected, setSelected] = useState<Set<string>>(new Set());
	const [busy, setBusy] = useState(false);
	const groups = useMemo(() => groupCandidates(list ?? []), [list]);

	useEffect(() => {
		void pluginCall<McpImportCandidate[]>("mcp", "importScan").then((found) => {
			const next = found ?? [];
			setList(next);
			setSelected(initialSelection(next));
		});
	}, []);

	const toggle = (key: string, on: boolean) =>
		setSelected((prev) => {
			const next = new Set(prev);
			if (on) next.add(key);
			else next.delete(key);
			return next;
		});

	const submit = async () => {
		const items = (list ?? []).filter((c) => selected.has(candidateKey(c))).map(({ source, sourcePath, name }) => ({ source, sourcePath, name }));
		setBusy(true);
		const res = await pluginCall<{ imported: string[]; skipped: string[] }>("mcp", "importApply", { items });
		setBusy(false);
		if (!res) return;
		const done = importedToast(res);
		toast(t(done.key, { n: done.n, m: done.m }));
		await onImported();
		onClose();
	};

	return (
		<Dialog title={t("title")} onClose={onClose}>
			<p className="text-sm text-ink-400">{t("intro")}</p>
			{list === null ? (
				<p className="text-sm text-ink-500">{t("loading")}</p>
			) : groups.length === 0 ? (
				<p className="text-sm text-ink-500">{t("none")}</p>
			) : (
				<div className="space-y-3 rounded-xl border hairline bg-ink-900/60 p-3.5">
					{groups.map((g) => (
						<section key={g.key} className="space-y-1">
							<h3 className="text-xs font-medium text-ink-500">
								{g.label}
								<span className="ml-1.5">({g.path})</span>
							</h3>
							{g.items.map((c) => (
								<CandidateRow key={candidateKey(c)} candidate={c} checked={selected.has(candidateKey(c))} onToggle={(on) => toggle(candidateKey(c), on)} existsLabel={t("exists")} />
							))}
						</section>
					))}
				</div>
			)}
			<p className="text-xs text-ink-500">{t("footer")}</p>
			<div className="flex justify-end gap-2">
				<Button variant="ghost" onClick={onClose}>
					{t("cancel")}
				</Button>
				<Button variant="primary" disabled={busy || selected.size === 0} onClick={() => void submit()}>
					{t("importN", { n: selected.size })}
				</Button>
			</div>
		</Dialog>
	);
}

function CandidateRow({ candidate, checked, onToggle, existsLabel }: { candidate: McpImportCandidate; checked: boolean; onToggle: (on: boolean) => void; existsLabel: string }) {
	return (
		<label className={clsx("flex min-w-0 items-center gap-2.5 py-1.5 text-sm", candidate.exists ? "cursor-not-allowed opacity-45" : "cursor-pointer")}>
			<input type="checkbox" disabled={candidate.exists} checked={!candidate.exists && checked} onChange={(e) => onToggle(e.target.checked)} className="size-4 shrink-0 accent-ember-500" />
			<span className="shrink-0 font-mono text-ink-100">{candidate.name}</span>
			<span className="min-w-0 flex-1 truncate text-xs text-ink-500" title={candidate.summary}>
				{candidate.summary}
			</span>
			{candidate.exists && <Badge>{existsLabel}</Badge>}
		</label>
	);
}
