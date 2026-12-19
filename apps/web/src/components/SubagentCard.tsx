import clsx from "clsx";
import { ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SubagentDetail, SubagentRun } from "@bambao/protocol";
import { localizeError } from "../lib/errors.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { NO_SUBAGENTS, selectSubagent, useStore } from "../lib/store.ts";
import { Markdown } from "./Markdown.tsx";
import { formatElapsed, isLive } from "./SubagentPanel.tsx";

const M = defineMessages({
	zh: { waits: "查询 ×{n}", open: "在右侧打开完整过程", task: "派发任务", result: "返回结果", tools: "{n} 次工具", files: "改 {n} 个文件", now: "正在 {x}", queued: "排队中" },
	en: { waits: "Checked ×{n}", open: "Open the full process on the right", task: "Task", result: "Result", tools: "{n} tool calls", files: "Changed {n} files", now: "Running {x}", queued: "Queued" },
});

/** First sentence of the task, cut short: a readable title instead of a truncated brief. */
function shortTitle(task: string): string {
	const one = task.trim().split(/[。！？\n]|\. /)[0] ?? "";
	return one.length > 60 ? `${one.slice(0, 60)}…` : one;
}

/** One-line digest of a final report: first prose line with markdown marks removed. */
function digest(output: string): string {
	const line = output
		.split("\n")
		.map((l) => l.replace(/^[\s>*#-]+/, "").replace(/[*_`]|\[([^\]]*)\]\([^)]*\)/g, "$1").trim())
		.find((l) => l.length > 3 && !/^\S+ \(.*\) — \w+$/.test(l));
	if (!line) return "";
	return line.length > 90 ? `${line.slice(0, 90)}…` : line;
}

const modelName = (m?: string) => (m ? (m.split("/").pop() ?? m) : "");

// Finished runs never change, so their detail is fetched once per window.
const details = new Map<string, SubagentDetail>();

// A long chat can hold many finished runs: at most two detail requests at a time, and only for cards that scrolled into view.
let inflight = 0;
const waiting: (() => void)[] = [];
function slot(): Promise<() => void> {
	const release = () => {
		inflight--;
		waiting.shift()?.();
	};
	if (inflight < 2) {
		inflight++;
		return Promise.resolve(release);
	}
	return new Promise((resolve) => waiting.push(() => {
		inflight++;
		resolve(release);
	}));
}

/** Final report and edited-file count of a finished run. */
function useFinished(run: SubagentRun, wanted: boolean) {
	const sessionId = useStore((s) => s.session?.id);
	const [detail, setDetail] = useState<SubagentDetail | undefined>(details.get(run.id));
	const done = !isLive(run);
	useEffect(() => {
		if (!wanted || !done || detail) return;
		let dead = false;
		const client = useStore.getState().client;
		if (!client || !sessionId) return;
		void slot().then((release) => {
			if (dead) return release();
			client
				.rpc("subagent.detail", { sessionId, id: run.id })
				.then((d) => {
					details.set(run.id, d);
					if (!dead) setDetail(d);
				})
				.catch(() => {})
				.finally(release);
		});
		return () => void (dead = true);
	}, [wanted, done, detail, sessionId, run.id]);
	const files = useMemo(() => {
		const set = new Set<string>();
		for (const s of detail?.steps ?? []) {
			if (s.kind !== "tool" || !s.tool || !/^(write|edit|multiedit)$/i.test(s.tool)) continue;
			const m = /"(?:file_)?path"\s*:\s*"([^"]+)"/.exec(s.args ?? "");
			if (m?.[1]) set.add(m[1]);
		}
		return set.size;
	}, [detail]);
	return { output: detail?.output, files };
}

function RunCard({ run, thinking, selected }: { run: SubagentRun; thinking?: string; selected: boolean }) {
	const t = useT(M);
	const [open, setOpen] = useState(false);
	const live = isLive(run);
	const box = useRef<HTMLDivElement>(null);
	const [seen, setSeen] = useState(false);
	useEffect(() => {
		const el = box.current;
		if (!el || seen) return;
		const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setSeen(true), { rootMargin: "200px" });
		io.observe(el);
		return () => io.disconnect();
	}, [seen]);
	const { output, files } = useFinished(run, seen);
	const count = useStore((s) => s.session?.messages.length ?? 0);
	// wait/status/ask/send calls aimed at this run live in its card instead of rows of their own.
	const checks = useMemo(() => {
		let n = 0;
		for (const m of useStore.getState().session?.messages ?? []) {
			if (m.role !== "assistant") continue;
			for (const b of m.content) {
				if (b.type !== "toolCall" || b.name !== "subagent") continue;
				const a = b.arguments as { action?: string; id?: string } | undefined;
				if (a?.id === run.id && a.action && !["run", "list", "stop"].includes(a.action)) n++;
			}
		}
		return n;
	}, [count, run.id]); // recount when messages are added, not on every streamed token
	const model = [modelName(run.model), thinking].filter(Boolean).join(" · ");
	const summary = live ? (run.currentTool ? t("now", { x: run.currentTool }) : run.state === "queued" ? t("queued") : "") : run.error ? localizeError(run.error) : output ? digest(output) : "";
	const failed = run.state === "failed";
	return (
		<div ref={box} className={clsx("overflow-hidden rounded-xl border hairline bg-ink-900/70", selected && "border-ember-500/40")}>
			<button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-ink-850">
				<span className={clsx("size-2 shrink-0 rounded-full", live ? "animate-pulse bg-ember-400" : failed ? "bg-rose-400" : "bg-emerald-500")} />
				<span className="shrink-0 rounded-full bg-ink-800 px-2 font-mono text-xs text-ink-300">{run.agent}</span>
				{model && <span className="hidden shrink-0 rounded-md border hairline px-1.5 font-mono text-[11px] text-ink-500 sm:inline">{model}</span>}
				<span className="min-w-0 flex-1 truncate text-sm font-medium text-ink-100">{shortTitle(run.task) || "—"}</span>
				<span className={clsx("shrink-0 font-mono text-xs tabular-nums", live ? "text-ember-300" : failed ? "text-rose-400" : "text-emerald-500")}>
					{live ? "● " : failed ? "✕ " : "✓ "}
					{formatElapsed((run.endedAt ?? Date.now()) - run.startedAt)}
				</span>
				<ChevronRight className={clsx("size-3.5 shrink-0 text-ink-500 transition-transform", open && "rotate-90")} />
			</button>
			{(files > 0 || !!run.toolCount || checks > 0 || summary) && (
				<div className="flex flex-wrap items-center gap-1.5 px-3 pb-2 pl-7 text-xs text-ink-400">
					{files > 0 && <span className="rounded-full bg-ink-800 px-2">{t("files", { n: files })}</span>}
					{run.toolCount ? <span className="rounded-full bg-ink-800 px-2">{t("tools", { n: run.toolCount })}</span> : null}
					{checks > 0 && <span className="rounded-full bg-ink-800 px-2">{t("waits", { n: checks })}</span>}
					{summary && <span className={clsx("min-w-0 truncate", failed ? "text-rose-400" : live && "text-ember-300")}>{summary}</span>}
				</div>
			)}
			{live && <div className="subagent-bar h-0.5 bg-ink-800"><i className="block h-full w-2/5 animate-pulse bg-ember-500/70" /></div>}
			{open && (
				<div className="space-y-3 border-t hairline bg-ink-950/40 px-3 py-2.5 pl-7 text-xs">
					<div>
						<div className="mb-1 font-mono text-[11px] text-ink-500">{t("task")}{run.model ? ` · ${run.model}` : ""}{thinking ? ` · thinking ${thinking}` : ""}</div>
						<p className="max-h-40 overflow-auto break-words whitespace-pre-wrap text-ink-300">{run.task}</p>
					</div>
					{output && (
						<div>
							<div className="mb-1 font-mono text-[11px] text-ink-500">{t("result")}</div>
							<div className="max-h-64 overflow-auto border-l-2 border-ink-700 pl-3 text-sm"><Markdown text={output} /></div>
						</div>
					)}
					<button type="button" onClick={() => selectSubagent(run.id)} className="text-ember-300 hover:underline">{t("open")} →</button>
				</div>
			)}
		</div>
	);
}

/**
 * Stand-in for the raw tool card of a `subagent` launch: one summary card per run, in both views.
 * Renders `fallback` while the panel knows nothing about the call (arguments still streaming, a management call, or an old background run).
 */
export function SubagentCard({ callId, args, fallback }: { callId: string; args?: Record<string, unknown>; fallback: React.ReactNode }) {
	const all = useStore((s) => s.session?.subagents ?? NO_SUBAGENTS);
	const selected = useStore((s) => s.subagentUi.selected);
	const runs = useMemo(() => all.filter((r) => r.callId === callId), [all, callId]);
	if (!runs.length) return <>{fallback}</>;
	const tasks = Array.isArray(args?.tasks) ? (args.tasks as { thinking?: unknown }[]) : [];
	return (
		<div className="space-y-1.5">
			{runs.map((r, i) => {
				const own = tasks[i]?.thinking ?? args?.thinking;
				return <RunCard key={r.id} run={r} thinking={typeof own === "string" ? own : undefined} selected={selected === r.id} />;
			})}
		</div>
	);
}
