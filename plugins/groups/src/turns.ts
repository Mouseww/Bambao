import { DEFAULT_RELEVANCE, QUIET_RELEVANCE, type Bot, type Group, type GroupMessage } from "./types.ts";

/** Words that address every member at once. */
const EVERYONE = ["所有人", "全体成员", "全体", "everyone", "all"];

export const PASS = "[PASS]";

type Named = Pick<Bot, "id" | "name">;

/**
 * The text with code and quotes blanked out (same length, newlines kept), so an @ inside a code block, inline code
 * or a "> quote" line does not count as addressing anyone.
 */
export function maskInert(text: string): string {
	const blank = (s: string) => s.replace(/[^\n]/g, " ");
	return text
		.replace(/(```|~~~)[\s\S]*?(\1|$)/g, blank)
		.replace(/`[^`\n]*`/g, blank)
		.replace(/^[ \t]*>.*$/gm, blank);
}

/**
 * Bot ids addressed with @name, in the order they appear. Longer names win over names that are their prefix
 * ("@写手长" is not "@写手"). Returns "all" when the text addresses everyone. Only `bots` count.
 */
export function parseMentions(text: string, bots: readonly Named[]): string[] | "all" {
	const masked = maskInert(text);
	const lower = masked.toLowerCase();
	for (const word of EVERYONE) {
		const re = new RegExp(`@${word}(?![\\p{L}\\p{N}_])`, "iu");
		if (re.test(lower)) return "all";
	}
	const byLength = [...bots].filter((b) => b.name.trim()).sort((a, b) => b.name.length - a.name.length);
	const hits: { at: number; id: string }[] = [];
	const taken: boolean[] = new Array(masked.length).fill(false);
	for (const bot of byLength) {
		const needle = `@${bot.name.toLowerCase()}`;
		let from = 0;
		for (;;) {
			const at = lower.indexOf(needle, from);
			if (at < 0) break;
			from = at + needle.length;
			if (taken[at]) continue;
			for (let i = at; i < at + needle.length; i++) taken[i] = true;
			hits.push({ at, id: bot.id });
		}
	}
	const ordered = hits.sort((a, b) => a.at - b.at).map((h) => h.id);
	return ordered.filter((id, i) => ordered.indexOf(id) === i);
}

/**
 * Mentions of `members` only. Names are matched against every bot first, so "@写手Pro" never counts as "@写手"
 * just because 写手Pro is not in this group.
 */
export function memberMentions(text: string, members: readonly string[], bots: readonly Named[]): string[] | "all" {
	const found = parseMentions(text, bots);
	return found === "all" ? "all" : found.filter((id) => members.includes(id));
}

/** Who answers a user message, in order. */
export function planRound(group: Pick<Group, "members" | "mode"> & { kind?: Group["kind"] }, text: string, bots: readonly Named[], picked?: readonly string[]): string[] {
	const ordered = group.members.filter((id) => bots.some((b) => b.id === id));
	if (!ordered.length) return [];
	// A private chat has one member and every message is for it.
	if (group.kind === "direct") return [ordered[0] as string];
	// Whoever the message already names (an @ in the text, or the member a thread reply carries on with) answers.
	const named = picked?.filter((id) => ordered.includes(id)) ?? [];
	if (named.length) return named;
	const mentioned = memberMentions(text, ordered, bots);
	if (mentioned === "all") return ordered;
	if (mentioned.length) return mentioned;
	if (group.mode === "mention") return [];
	return group.mode === "all" ? ordered : [ordered[0] as string];
}

/** Members a bot's reply hands on to (never the speaker itself). */
export function handoffs(reply: string, speakerId: string, group: Pick<Group, "members">, bots: readonly Named[]): string[] {
	const others = group.members.filter((id) => id !== speakerId && bots.some((b) => b.id === id));
	const mentioned = memberMentions(reply, others, bots);
	return mentioned === "all" ? others : mentioned;
}

/** The queue after a reply: hand-offs join the end unless they are already waiting. */
export function extendQueue(queue: readonly string[], next: readonly string[]): string[] {
	return [...queue, ...next.filter((id, i) => !queue.includes(id) && next.indexOf(id) === i)];
}

/** The bot chose to stay quiet (or produced nothing). */
export function isPass(text: string): boolean {
	const t = text.trim();
	return !t || /^\[?\s*pass\s*\]?[.。!！]?$/i.test(t);
}

/** Models like to start with their own name ("写手：..."); the UI already shows who spoke. */
export function cleanReply(text: string, name: string): string {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return text.replace(new RegExp(`^\\s*(\\*\\*)?${escaped}(\\*\\*)?\\s*[:：]\\s*`), "").trim();
}

function speakerName(m: GroupMessage, bots: readonly Named[], selfId: string): string {
	if (m.from.kind === "user") return "用户";
	if (m.from.kind === "system") return "系统";
	if (m.from.botId === selfId) return "你";
	return bots.find((b) => b.id === (m.from as { botId: string }).botId)?.name ?? "已移出的成员";
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const flat = (s: string) => s.replace(/\s+/g, " ").trim();

/** Replies longer than this are asked to end with a "[摘要]" line. */
export const SUMMARY_MIN = 300;
const SUMMARY_MAX = 80;
/** Full-text part of a turn prompt, in characters; older entries drop to one line beyond it. */
export const FULL_BUDGET = 12_000;
const INDEX_ON_REBUILD = 15;

/** Splits a trailing "[摘要] ..." line off a reply. */
export function extractSummary(text: string): { text: string; summary?: string } {
	const m = /\n[ \t]*\[摘要\][:：]?[ \t]*([^\n]+)\s*$/.exec(text);
	if (!m) return { text };
	const summary = flat(m[1] ?? "").slice(0, SUMMARY_MAX);
	return { text: text.slice(0, m.index).trimEnd(), ...(summary ? { summary } : {}) };
}

/** Rule-based one-liner: the opening, plus mentions, file names, status words and a closing question when they fell outside it. */
export function fallbackSummary(text: string): string {
	const t = flat(text);
	const head = clip(t, SUMMARY_MAX);
	if (t.length <= SUMMARY_MAX) return head;
	const extras: string[] = [];
	const add = (v: string | undefined) => {
		if (v && !head.includes(v) && !extras.includes(v)) extras.push(v);
	};
	for (const x of t.match(/@[\p{L}\p{N}_]+/gu) ?? []) add(x);
	for (const x of t.match(/[\w一-龥-]+\.[A-Za-z0-9]{1,5}\b/g) ?? []) add(x);
	for (const x of t.match(/未通过|已完成|完成|出错|失败|通过/g) ?? []) add(x);
	const q = /[^。！？!?.]*[？?]\s*$/.exec(t);
	if (q) add(clip(q[0].trim(), 40));
	return extras.length ? `${head} [${extras.slice(0, 6).join(" ")}]` : head;
}

const oneLine = (m: GroupMessage, bots: readonly Named[], selfId: string) => `#${m.seq} ${speakerName(m, bots, selfId)}：${m.summary ?? fallbackSummary(m.text)}`;

/** Messages as "#seq name: text" blocks, newest last, full text. */
export function transcript(messages: readonly GroupMessage[], bots: readonly Named[], selfId: string): string {
	return messages.map((m) => `#${m.seq} ${speakerName(m, bots, selfId)}: ${m.text}`).join("\n\n");
}

export interface TurnPromptInput {
	group: Pick<Group, "name" | "mode" | "members">;
	bot: Named;
	/** Messages the bot has not been shown yet; on a rebuild, all of them. */
	fresh: readonly GroupMessage[];
	bots: readonly Named[];
	/** Who called on this bot, when it was @-mentioned. */
	calledBy?: string;
	/** Host mode: members who answered without handing on; the host is asked to wrap up. */
	wrapUp?: string[];
	/** This bot's topic relevance (0-10), when the host has rated it. */
	relevance?: number;
	/** The bot's session is new or was lost: give an index instead of replaying. */
	rebuilt?: boolean;
	/** Messages in the group in total. */
	total?: number;
	/** The turn is inside the thread of this root message, not the main stream. */
	thread?: number;
}

const isSelf = (m: GroupMessage, botId: string) => m.from.kind === "bot" && m.from.botId === botId;

/** Whether the bot must see message `i` of `list` in full. */
function mustRead(list: readonly GroupMessage[], i: number, { group, bot }: TurnPromptInput, lastOther: number): boolean {
	const m = list[i] as GroupMessage;
	if (m.from.kind === "user") return true;
	if (m.mentions?.includes(bot.id)) return true;
	if (m.from.kind !== "bot") return false;
	if (group.mode === "host" && group.members[0] === bot.id) return true;
	const speaker = m.from.botId;
	// A reply from someone this bot called on in an earlier message of its own.
	if (list.slice(0, i).some((p) => isSelf(p, bot.id) && (p.mentions ?? []).includes(speaker))) return true;
	// Round table: the member who just spoke.
	return group.mode === "all" && i === lastOther;
}

/** The message a bot's session receives for one turn: what concerns it in full, the rest as one-line index entries. */
export function turnPrompt(input: TurnPromptInput): string {
	const { group, bot, fresh, bots, calledBy, rebuilt, wrapUp, relevance } = input;
	/** A new thread session has not seen the message the thread hangs on, even when it was the bot's own: show it once. */
	const rootOfOwn = (m: GroupMessage) => Boolean(rebuilt) && input.thread !== undefined && m.seq === input.thread;
	const hidden = (m: GroupMessage) => isSelf(m, bot.id) && !rootOfOwn(m);
	// Own messages stay in `visible` only so hand-offs can be traced; they are never shown back.
	const visible = fresh.filter((m) => !(m.from.kind === "system" && m.status === "error") && !isPass(m.text));
	let lastOther = -1;
	visible.forEach((m, i) => {
		if (m.from.kind === "bot" && !hidden(m)) lastOther = i;
	});
	const full = new Set<number>();
	visible.forEach((m, i) => {
		if (rootOfOwn(m) || (!hidden(m) && mustRead(visible, i, input, lastOther))) full.add(i);
	});
	// Over budget: the oldest drop to a line; the latest user message always stays whole.
	const latestUser = [...visible.keys()].reverse().find((i) => visible[i]?.from.kind === "user");
	let size = [...full].reduce((n, i) => n + (visible[i]?.text.length ?? 0), 0);
	for (const i of [...full].sort((a, b) => a - b)) {
		if (size <= FULL_BUDGET) break;
		if (i === latestUser) continue;
		full.delete(i);
		size -= visible[i]?.text.length ?? 0;
	}
	const indexed = visible.filter((m, i) => !full.has(i) && !hidden(m));
	const shownIndex = rebuilt ? indexed.slice(-INDEX_ON_REBUILD) : indexed;
	const fulls = visible.filter((_, i) => full.has(i));

	const parts: string[] = [];
	if (rebuilt && input.thread !== undefined) parts.push(`群「${group.name}」里一个话题串（根消息 #${input.thread}）共 ${input.total ?? fresh.length} 条消息，你是第一次进这个串。需要背景时用 group_history 工具查（可按 #编号、发言者、关键词）。`);
	else if (rebuilt) parts.push(`群「${group.name}」共 ${input.total ?? fresh.length} 条消息。你是新加入或刚重置的，需要背景时用 group_history 工具查（可按 #编号、发言者、关键词）。`);
	else if (input.thread !== undefined) parts.push(`群「${group.name}」里一个话题串（根消息 #${input.thread}）的新消息：`);
	else parts.push(`群「${group.name}」里的新消息：`);
	if (shownIndex.length) parts.push(`## 其他消息（摘要，要看全文用 group_history）\n${shownIndex.map((m) => oneLine(m, bots, bot.id)).join("\n")}`);
	if (fulls.length) parts.push(`## 需要你回应的消息\n${transcript(fulls, bots, bot.id)}`);
	if (!shownIndex.length && !fulls.length) parts.push("没有新消息。");
	const called = wrapUp?.length ? `${wrapUp.join("、")} 已经回答完了，请你收尾：任务还没完成就 @ 下一位安排下一步，完成了就给用户汇总结论。` : calledBy ? `${calledBy} 点名让你回答。` : "";
	const eager = relevance === undefined ? "" : relevance >= 7 ? `你和当前话题高度相关（${relevance}/10），请积极、具体地发言。` : relevance > QUIET_RELEVANCE + 1 ? `你和当前话题相关度一般（${relevance}/10），有独到的补充再说，没有就回复 ${PASS}。` : calledBy || wrapUp?.length ? `你和当前话题相关度较低（${relevance}/10），但这次被点名了，简短回应即可。` : `你和当前话题相关度很低（${relevance}/10），除非有关键补充，否则回复 ${PASS}。`;
	return `${parts.join("\n\n")}\n\n---\n${called}${eager}现在轮到你（${bot.name}）发言。不要列举或检查可用的工具和技能，不要先读 skill，直接处理上面的消息并动手做事。直接说你要说的话，开头不要写自己的名字。没有可补充的就只回复 ${PASS}。`;
}

export interface GroupSectionInput {
	group: Pick<Group, "name" | "topic" | "members"> & Partial<Pick<Group, "mode" | "kind">>;
	bot: Bot;
	bots: readonly Bot[];
	roomDir: string;
	/** Prompt text of the bot's chosen agent mode, stacked under the persona. */
	modeBody?: string;
	/** Workspace projects the group may use (names). */
	projects?: readonly string[];
}

/** How several rounds of talk work for this bot, depending on the group's mode and its seat. */
function turnRule(group: GroupSectionInput["group"], bot: Bot): string {
	if (group.mode === "mention") return `- 这个群只有被 @ 点名的成员才会发言：你被点名时认真回答；需要别的成员配合时可以 @ 他。`;
	if (group.mode === "all") return `- 这是圆桌讨论，会分多轮进行，同一轮里你可能还看不到其他成员本轮的发言，下一轮才能看到：看到其他成员的发言后，可以回应、追问、反驳或补充，不要只重复自己说过的。想不出新的内容就回复 ${PASS}；大家都 PASS 时讨论结束。`;
	if (group.members[0] === bot.id) return `- 你是主持人，负责把事情推到做完，不要等用户来催进度。成员回答后发言权会回到你：任务还没完成就继续 @ 下一位成员安排下一步（写明做什么、交付什么），完成了才给用户汇总结论。分派任务必须在正文里 @ 对方，只说“我会安排”不会让任何人动。收到成员的完成或失败反馈后，先核对结果再决定下一步，不要只回一句“收到”。没有要补充的才回复 ${PASS}。`;
	return `- 你回答后发言权会回到主持人，由他决定是继续讨论还是汇总。被安排了活就直接做完，回复里写清结果、产出文件和遇到的问题，不要只回“收到”；需要其他成员配合时可以直接 @ 他。`;
}

/** System prompt section for a bot's session in a group: who it is, who else is here, the rules of the room. */
export function groupSection({ group, bot, bots, roomDir, modeBody, projects }: GroupSectionInput): string {
	if (group.kind === "direct") {
		return `# 你在和用户私聊
你是「${bot.name}」，正在和用户一对一聊天，用户的每条消息都是对你说的。

## 你的人设
${bot.persona.trim() || "（未设置，做一个有帮助的助手）"}
${modeBody?.trim() ? `
## 工作模式
${modeBody.trim()}
` : ""}
## 规矩
- 直接回答，不需要 @ 任何人，也不要回复 ${PASS}。
- 回复要简洁，除非用户要的是长篇成稿。
- 每次发言都不要检查、列举可用的工具或 skill，也不要为此先读 skill 文件：直接处理收到的消息和安排的工作。
- 你的工作文件夹是 ${roomDir}，要交付的文件写在这里，并在回复里说出文件名。
- 你在无人值守地运行，不能向用户提问；拿不准时按最合理的理解去做，并说明假设。`;
	}
	const others = group.members
		.filter((id) => id !== bot.id)
		.map((id) => bots.find((b) => b.id === id))
		.filter((b): b is Bot => Boolean(b))
		.map((b) => `- ${b.name}：${b.intro || "（无简介）"}`)
		.join("\n");
	return `# 你在一个群聊里
你是「${bot.name}」，在群「${group.name}」里和用户以及其他 AI 成员一起协作。${group.topic ? `群话题：${group.topic}。` : ""}

## 你的人设
${bot.persona.trim() || "（未设置，做一个有帮助的成员）"}
${modeBody?.trim() ? `
## 工作模式
${modeBody.trim()}
` : ""}
## 其他成员
${others || "（没有其他成员）"}

${projects?.length ? `
## 工作区项目
这个群被授权使用下面这些真实项目，不用只在群里空谈：
${projects.map((n) => `- ${n}`).join("\n")}
- 要看项目里的内容：用 project_read（看目录或文件，project 填项目名）；不确定有哪些就先 project_list。
- 要让项目动手做事或回答需要在项目里查才知道的问题：用 project_task，把任务写成完整的一段话（项目那边看不到群聊）。默认只读；群权限允许时才能 access=edits 改文件。同一项目的后续任务会接着上一次的会话。
- 先自己读、再派活；拿到结果后在群里用自己的话汇报，说明依据的文件或结论，别整段照搬。
` : ""}
## 群聊规矩
- 只以「${bot.name}」的身份说话，不要替其他成员发言，不要模拟对话。
- 需要别的成员接手时，用 @名字 点名（例如 @${bots.find((b) => b.id !== bot.id && group.members.includes(b.id))?.name ?? "成员"}），并说清楚要他做什么。@ 会立刻让对方发言，所以只在需要对方现在接手时才用；只是提到某人（比如"以后可以再找写手"）就直接写名字，不加 @。
- 没有新的、有用的内容可补充时，只回复 ${PASS}。
- 代码块、行内代码和 ">" 引用里的 @ 不算点名；要点名请在正文里直接写。
${turnRule(group, bot)}
- 你会收到「需要你回应的消息」原文，和其他消息的一行摘要（#编号）。要看某条全文或更早的讨论，调用 group_history 工具，不要凭摘要猜。
- 回复超过 ${SUMMARY_MIN} 字时，在末尾另起一行写 "[摘要] 一句话"（不超过 ${SUMMARY_MAX} 字，写结论和要别人做的事），其他成员会看到它而不是全文。短回复不用写。
- 回复要简洁，除非用户要的是长篇成稿。
- 强约束：每次发言都不要检查、列举可用的工具或 skill，也不要为此先读 skill 文件；需要用工具时直接用，把这一轮的精力放在被安排的工作上。
- 有些消息在「话题串」里（回复挂在某条消息下）：你在哪个串里被叫到，就只在那个串里回复，上下文以那个串为准。
- 群共享文件夹是 ${roomDir}，所有成员都能看到；要交付的文件写在这里，并在回复里说出文件名。
- 你在无人值守地运行，不能向用户提问；拿不准时按最合理的理解去做，并说明假设。`;
}

/** Prompt asking the host to rate how relevant the current topic is to each member. */
export function relevancePrompt(group: Pick<Group, "name" | "topic">, members: readonly Bot[], recent: readonly GroupMessage[], bots: readonly Named[]): string {
	const list = members.map((b) => `- ${b.name}：${b.intro || b.persona.slice(0, 60) || "（无简介）"}`).join("\n");
	const talk = recent.length ? recent.slice(-12).map((m) => oneLine(m, bots, "")).join("\n") : "（还没有消息）";
	return `你是群「${group.name}」的主持人。${group.topic ? `群话题：${group.topic}。` : ""}请根据最近的讨论，给每个成员打一个“和当前话题的相关度”，0-10 的整数（10 = 正是他的专长、应该积极发言，0 = 基本无关、应该少说话），像真实群聊里谁该多说、谁该潜水。

## 成员
${list}

## 最近的消息
${talk}

只输出一个 JSON 对象，键是成员名，值是整数，不要任何其他文字。例如：{"写手": 8, "评审": 3}`;
}

/** Relevance scores out of a host reply: names matched to ids, clamped to 0-10; members it left out keep their old (or the default) score. Undefined when nothing usable. */
export function parseRelevance(text: string, members: readonly Named[], previous: Record<string, number> = {}): Record<string, number> | undefined {
	const m = /\{[\s\S]*\}/.exec(text);
	if (!m) return undefined;
	let raw: unknown;
	try {
		raw = JSON.parse(m[0]);
	} catch {
		return undefined;
	}
	if (!raw || typeof raw !== "object") return undefined;
	const byName = new Map(Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k.replace(/^@/, "").trim().toLowerCase(), Number(v)]));
	const out: Record<string, number> = {};
	let hit = 0;
	for (const b of members) {
		const v = byName.get(b.name.toLowerCase());
		if (v !== undefined && Number.isFinite(v)) {
			out[b.id] = Math.min(10, Math.max(0, Math.round(v)));
			hit++;
		} else out[b.id] = previous[b.id] ?? DEFAULT_RELEVANCE;
	}
	return hit ? out : undefined;
}

/** Relevance from which a member chimes in on other bots' messages without being called. */
export const HOT_RELEVANCE = 7;
/** Most times a member may speak in one round without being called on. */
export const UNCALLED_LIMIT = 3;

export interface EagerInput {
	group: Pick<Group, "members" | "relevance" | "cursor">;
	messages: readonly GroupMessage[];
	bots: readonly Named[];
	/** The user message that started the round; nothing older concerns anyone. */
	roundSeq: number;
	/** botId -> highest seq already shown to it in this round. */
	seen: Readonly<Record<string, number>>;
	/** botId -> times it has spoken in this round. */
	spoken: Readonly<Record<string, number>>;
	/** Bots talking right now. */
	busy: readonly string[];
}

/**
 * Round table, event-driven: who wants to speak now, given what each member has not seen yet. Called on (@) always;
 * a user message nobody was singled out in draws everyone who is not quiet; other bots' messages draw only the
 * "hot" members (and only a few times each). Most relevant first, then seat order.
 */
export function eagerMembers({ group, messages, bots, roundSeq, seen, spoken, busy }: EagerInput): { id: string; calledBy?: string }[] {
	const out: { id: string; calledBy?: string; score: number; at: number }[] = [];
	group.members.forEach((id, at) => {
		if (busy.includes(id) || !bots.some((b) => b.id === id)) return;
		const floor = Math.max(seen[id] ?? 0, group.cursor[id] ?? 0, roundSeq - 1);
		const unseen = messages.filter((m) => m.seq > floor && m.from.kind !== "system" && !(m.from.kind === "bot" && m.from.botId === id) && !isPass(m.text));
		if (!unseen.length) return;
		const score = group.relevance?.[id] ?? DEFAULT_RELEVANCE;
		const call = unseen.find((m) => m.mentions?.includes(id));
		if (call) {
			out.push({ id, calledBy: speakerName(call, bots, id), score, at });
			return;
		}
		if ((spoken[id] ?? 0) >= UNCALLED_LIMIT) return;
		const open = unseen.some((m) => m.from.kind === "user" && !(m.mentions ?? []).length);
		const chat = unseen.some((m) => m.from.kind === "bot");
		// A message to the whole room reaches everyone (relevance only sets how eagerly they answer); bots' talk draws everyone who is not quiet; they end it by passing.
		if (open || (chat && score > QUIET_RELEVANCE)) out.push({ id, score, at });
	});
	return out.sort((a, b) => b.score - a.score || a.at - b.at).map(({ id, calledBy }) => ({ id, ...(calledBy ? { calledBy } : {}) }));
}
