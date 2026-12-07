import { defineMessages } from "../../lib/i18n.ts";

/** What a tool is doing, in plain words (the draft only carries the tool's name). */
export const W = defineMessages({
	zh: { read: "正在读文件", write: "正在写文件", command: "正在运行命令", web: "正在搜索网页", project: "正在查看项目", task: "正在安排任务", member: "正在提议新成员", history: "正在翻看之前的聊天", other: "正在使用 {tool}", think: "{name} 正在思考" },
	en: { read: "reading files", write: "writing files", command: "running a command", web: "browsing the web", project: "looking at a project", task: "arranging a task", member: "proposing a member", history: "reading earlier chat", other: "using {tool}", think: "{name} is thinking" },
});

type WKey = keyof typeof W.zh;

/** The key of the plain-words phrase for a tool name. */
export function toolKey(tool: string): Exclude<WKey, "think"> {
	const n = tool.toLowerCase();
	if (/^(read|grep|find|ls|glob|view|cat)/.test(n)) return "read";
	if (/^(edit|write|multiedit|apply_patch|notebook)/.test(n)) return "write";
	if (/^(bash|shell|exec|run|terminal)/.test(n)) return "command";
	if (/^(web_|browser_)/.test(n)) return "web";
	if (/^project_/.test(n)) return "project";
	if (/^task_/.test(n)) return "task";
	if (n === "member_propose") return "member";
	if (n === "group_history") return "history";
	return "other";
}
