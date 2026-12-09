// One grey line under a finished tool call: what came of it, read straight from the call's arguments and result.
// Nothing is interpreted (no test-runner parsing, no model): a tool without a rule here simply gets no line.
// Self-contained (no store or i18n import) so it stays a pure function that tests can call directly.
export type NoteLang = "zh" | "en";

const M = {
	zh: {
		failed: "失败",
		exit: "退出码 {code}",
		lastLine: "最后一行：{x}",
		noOutput: "无输出",
		cutOutput: "输出已截断",
		lines: "{n} 行",
		matches: "{n} 处匹配",
		noMatch: "无匹配",
		items: "{n} 项",
		chars: "{n} 字",
		cutPage: "已截断",
	},
	en: {
		failed: "Failed",
		exit: "exit code {code}",
		lastLine: "last line: {x}",
		noOutput: "no output",
		cutOutput: "output cut",
		lines: "{n} lines",
		matches: "{n} matches",
		noMatch: "no matches",
		items: "{n} items",
		chars: "{n} chars",
		cutPage: "cut",
	},
};
type Key = keyof (typeof M)["zh"];
const fill = (template: string, v?: Record<string, string | number>) => (v ? template.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m)) : template);

export interface ToolNoteInput {
	/** Tool name as the app shows it (read, edit, bash, browser_fetch ...). */
	name: string;
	args: Record<string, unknown> | undefined;
	/** The result's text; empty while it has not arrived. */
	text: string;
	isError: boolean;
	/** The text is only the start of the result (the end is missing). */
	cut: boolean;
	/** The call has a result. */
	done: boolean;
}

const SEP = " · ";
const clip = (v: string, n = 80) => {
	const one = v.replace(/\s+/g, " ").trim();
	return one.length > n ? `${one.slice(0, n)}…` : one;
};
const str = (a: Record<string, unknown> | undefined, ...keys: string[]) => {
	for (const k of keys) if (typeof a?.[k] === "string") return a[k] as string;
	return "";
};
const lineCount = (s: string) => (s ? s.replace(/\r?\n$/, "").split(/\r?\n/).length : 0);
const nonEmptyLines = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/** Lines added and removed by an edit, counted from what the model asked for; works the same for every agent runtime. */
function editDelta(args: Record<string, unknown> | undefined): { add: number; del: number } | undefined {
	const pairs: { o: string; n: string }[] = [];
	const edits = args?.edits;
	if (Array.isArray(edits)) {
		for (const e of edits) {
			const r = (e ?? {}) as Record<string, unknown>;
			pairs.push({ o: str(r, "oldText", "old_string", "oldString"), n: str(r, "newText", "new_string", "newString") });
		}
	} else pairs.push({ o: str(args, "oldText", "old_string", "oldString"), n: str(args, "newText", "new_string", "newString") });
	if (!pairs.some((p) => p.o || p.n)) return undefined;
	return { add: pairs.reduce((s, p) => s + lineCount(p.n), 0), del: pairs.reduce((s, p) => s + lineCount(p.o), 0) };
}

export function toolNote(input: ToolNoteInput, lang: NoteLang): string | undefined {
	if (!input.done) return undefined;
	const say = (k: Key, v?: Record<string, string | number>) => fill(M[lang][k], v);
	const { args, text, isError, cut } = input;
	const name = input.name.toLowerCase();
	const lines = nonEmptyLines(text);

	if (isError) {
		const code = name === "bash" ? /exited with code (\d+)/i.exec(text)?.[1] : undefined;
		// The status line the shell appends is not the error itself.
		const first = lines.find((l) => !/^command exited with code/i.test(l));
		return [say("failed"), code ? say("exit", { code }) : "", first ? clip(first) : ""].filter(Boolean).join(SEP);
	}

	if (name === "bash") {
		const tail = cut ? say("cutOutput") : lines.length ? say("lastLine", { x: clip(lines[lines.length - 1]!) }) : say("noOutput");
		return [say("exit", { code: 0 }), tail].join(SEP);
	}
	if (name === "write") {
		const n = lineCount(str(args, "content"));
		return n ? say("lines", { n }) : undefined;
	}
	if (name === "edit" || name === "multiedit") {
		const d = editDelta(args);
		return d ? `+${d.add} −${d.del} ${say("lines", { n: "" }).trim()}`.trim() : undefined;
	}
	if (name === "read") return clip(str(args, "path", "file_path"), 90) || undefined;
	if (name === "grep" || name === "search") {
		if (!lines.length || /^(no matches|未找到|没有匹配)/i.test(lines[0]!)) return say("noMatch");
		const where = /^([^\s:]+:\d+)/.exec(lines[0]!)?.[1];
		return [say("matches", { n: cut ? `≥${lines.length}` : lines.length }), where ?? ""].filter(Boolean).join(SEP);
	}
	if (name === "find" || name === "glob" || name === "ls") return lines.length ? say("items", { n: cut ? `≥${lines.length}` : lines.length }) : say("items", { n: 0 });
	if (name === "browser_fetch") {
		const status = /^HTTP (\d{3})/m.exec(text)?.[1];
		if (!status) return undefined;
		const title = /^标题：(.+)$/m.exec(text)?.[1];
		const total = /共 (\d+) 字/.exec(text)?.[1];
		const body = text.includes("\n\n") ? text.slice(text.indexOf("\n\n") + 2) : "";
		const chars = total ? Number(total) : body.length;
		return [`HTTP ${status}`, title ? `「${clip(title, 40)}」` : "", say("chars", { n: chars.toLocaleString("en-US") }) + (total ? `，${say("cutPage")}` : "")].filter(Boolean).join(SEP);
	}
	return undefined;
}
