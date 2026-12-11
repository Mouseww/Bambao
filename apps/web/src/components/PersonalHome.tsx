import clsx from "clsx";
import { BarChart3, ChevronRight, CircleHelp, Clock, FileSpreadsheet, FileText, Flame, Mail, MessageCircle, PenLine, Presentation, Share2, Sparkles, Star, Video, Wrench, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { AutomationTask } from "@bambao/protocol";
import { haptic } from "../lib/haptics.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { onPluginChange, openSession, type PendingQuestion, pluginCall, refreshCommands, toast, useStore } from "../lib/store.ts";
import { delegatedRuns, delegationTitle } from "../lib/spaces.ts";
import { answerStar, REPO_URL, useStar } from "../lib/star.ts";
import { openExternal } from "../lib/links.ts";
import { CenterGuideCard } from "./AccountView.tsx";
import { loadCenter } from "../lib/center.ts";
import { Badge, Button, HeroMark } from "./ui.tsx";

const M = defineMessages({
	zh: {
		briefing: "今日简报",
		noBriefing: "还没有简报。对 Bambao 说「每天 8 点给我一份简报」即可开启。",
		briefingOn: "每天 {time} 生成，存为笔记",
		briefingOff: "未开启",
		delegations: "委派中",
		delegationsHint: "Bambao 派到项目里的活",
		noDelegations: "还没有派出去的活。",
		running: "进行中",
		done: "最近完成",
		automations: "自动化",
		noAutomations: "没有自动化任务。",
		next: "下次 {at}",
		paused: "已暂停",
		open: "查看",
		needsYou: "等你回答",
		answerPlaceholder: "或者直接写答案…",
		send: "回答",
		gone: "这个问题已经不需要回答了（运行已结束）",
		canDo: "Bambao 能做什么",
		hello: "想做点什么？",
		helloHint: "说一句就好，剩下的交给我：查资料、做文件、写报告",
		starTitle: "帮到你了的话，给一颗 Star 吧",
		starBody: "Bambao 是开源的，Star 能让还在找这类工具的人看到它。不想点也没关系，以后不再打扰。",
		starYes: "去点 Star",
		starLater: "以后再说",
		cat_office: "办公",
		cat_creative: "创作",
		cat_utility: "工具",
	},
	en: {
		briefing: "Today's briefing",
		noBriefing: "No briefing yet. Tell the assistant \"brief me every day at 8\" to turn it on.",
		briefingOn: "Every day at {time}, saved as a note",
		briefingOff: "Off",
		delegations: "Delegated",
		delegationsHint: "Work the assistant handed to projects",
		noDelegations: "Nothing handed out yet.",
		running: "Running",
		done: "Recently done",
		automations: "Automations",
		noAutomations: "No automations.",
		next: "Next {at}",
		paused: "Paused",
		open: "Open",
		needsYou: "Waiting for you",
		answerPlaceholder: "Or type an answer…",
		send: "Answer",
		gone: "This question is no longer open (the run ended)",
		canDo: "What I can do for you",
		hello: "What shall we do?",
		helloHint: "Just say it — research, files and reports are my job",
		starTitle: "If this helped, a star means a lot",
		starBody: "Bambao is open source, and stars help the next person find it. No thanks is fine too — this will not ask again.",
		starYes: "Star it",
		starLater: "Not now",
		cat_office: "Office",
		cat_creative: "Creative",
		cat_utility: "Tools",
	},
});

interface Overview {
	briefing: { name: string; text: string } | null;
	settings: { enabled: boolean; time: string };
}

/** Mirrors the skills plugin's `catalog` rpc: a shipped capability the user can ask for by name. */
interface SkillCard {
	name: string;
	title: string;
	tagline: string;
	category: "office" | "creative" | "utility";
	examples: string[];
}

const CARD_ICON: Record<string, React.ReactNode> = {
	"office-pptx": <Presentation className="size-4" />,
	"office-docx": <FileText className="size-4" />,
	"office-xlsx": <FileSpreadsheet className="size-4" />,
	"diagram-chart": <BarChart3 className="size-4" />,
	"work-report": <PenLine className="size-4" />,
	"meeting-minutes": <MessageCircle className="size-4" />,
	"email-writing": <Mail className="size-4" />,
	"novel-writing": <Sparkles className="size-4" />,
	"make-video": <Video className="size-4" />,
	"make-poster": <Flame className="size-4" />,
	"web-research": <CircleHelp className="size-4" />,
	"pc-maintenance": <Wrench className="size-4" />,
};

function Card({ icon, title, hint, children }: { icon: React.ReactNode; title: string; hint?: string; children: React.ReactNode }) {
	return (
		<section className="spotlight rounded-xl border hairline bg-ink-900/60 p-4">
			<h2 className="mb-3 flex items-center gap-2 text-sm font-medium text-ink-100">
				{icon}
				{title}
				{hint && <span className="ml-auto text-xs font-normal text-ink-500">{hint}</span>}
			</h2>
			{children}
		</section>
	);
}

/** One question a delegated run is waiting on: option buttons plus a free answer. */
function QuestionRow({ q, project, title }: { q: PendingQuestion; project: string; title: string }) {
	const t = useT(M);
	const [text, setText] = useState("");
	const send = async (answer: string) => {
		const r = await pluginCall<{ ok: boolean }>("assistant", "answer", { id: q.id, text: answer });
		if (r && !r.ok) toast(t("gone"));
	};
	return (
		<li className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] p-3">
			<div className="mb-1 flex items-center gap-2 text-xs text-ink-500">
				<button type="button" onClick={() => void openSession(q.sessionId)} className="truncate hover:text-ember-300">
					{title}
				</button>
				<span className="font-mono">{project}</span>
			</div>
			<p className="mb-2 text-sm whitespace-pre-wrap text-ink-100">{q.question}</p>
			{q.options.length > 0 && (
				<div className="mb-2 flex flex-wrap gap-1.5">
					{q.options.map((o) => (
						<button key={o} type="button" onClick={() => void send(o)} className="rounded-md border border-ink-700 bg-ink-800 px-2.5 py-1 text-xs text-ink-100 hover:border-ember-500/60">
							{o}
						</button>
					))}
				</div>
			)}
			<form
				className="flex gap-2"
				onSubmit={(e) => {
					e.preventDefault();
					if (text.trim()) void send(text);
				}}
			>
				<input value={text} onChange={(e) => setText(e.target.value)} placeholder={t("answerPlaceholder")} className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-2 py-1 text-xs text-ink-100 outline-none focus:border-ember-500/60" />
				<button type="submit" disabled={!text.trim()} className="rounded-md bg-ember-500 px-3 py-1 text-xs font-medium text-white disabled:opacity-40">
					{t("send")}
				</button>
			</form>
		</li>
	);
}

const Empty = ({ text }: { text: string }) => <p className="text-xs text-ink-500">{text}</p>;

/**
 * The one-time star card. Deliberately quiet: no image, no exclamation marks, two small buttons and an X. It is not a
 * gate and not a modal — the page works exactly the same without touching it.
 */
function StarCard({ onAnswer }: { onAnswer: (starred: boolean) => void }) {
	const t = useT(M);
	return (
		<section className="relative rounded-xl border border-ember-500/25 bg-ember-500/[0.05] p-4">
			<button type="button" onClick={() => onAnswer(false)} title={t("starLater")} aria-label={t("starLater")} className="absolute top-2.5 right-2.5 grid size-6 place-items-center rounded-md text-ink-500 transition-colors hover:bg-ink-800 hover:text-ink-200">
				<X className="size-3.5" />
			</button>
			<div className="flex items-start gap-3 pr-6">
				<span className="grid size-9 shrink-0 place-items-center rounded-lg bg-ember-500/12 text-ember-300">
					<Star className="size-4" />
				</span>
				<div className="min-w-0 flex-1">
					<h2 className="text-sm font-medium text-ink-100">{t("starTitle")}</h2>
					<p className="mt-1 text-sm leading-relaxed text-ink-400">{t("starBody")}</p>
					<div className="mt-3 flex flex-wrap items-center gap-2">
						<Button
							variant="primary"
							onClick={() => {
								onAnswer(true);
								void openExternal(REPO_URL);
							}}
						>
							<Star className="size-4" /> {t("starYes")}
						</Button>
						<Button variant="ghost" onClick={() => onAnswer(false)}>
							{t("starLater")}
						</Button>
					</div>
				</div>
			</div>
		</section>
	);
}

/**
 * The skill rail above the input: one compact pill per shipped skill, the way an agent workbench offers capabilities.
 * No heading and no grid — a returning user wants to start working, not read a feature list. Clicking one puts its
 * example request in the input so the user can adjust it before sending, rather than sending blind.
 */
function SkillRail({ cards, onPick }: { cards: SkillCard[]; onPick: (text: string) => void }) {
	const t = useT(M);
	if (cards.length === 0) return null;
	return (
		<div className="rail-x -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1" role="group" aria-label={t("canDo")}>
			{cards.map((c) => (
				<button
					key={c.name}
					type="button"
					onClick={() => onPick(c.examples[0] ?? c.title)}
					title={c.examples[0] ?? c.tagline}
					className={clsx(
						"spotlight tap-press flex h-8 shrink-0 items-center gap-1.5 rounded-full border hairline bg-ink-900/70 px-3 text-sm text-ink-300 transition-colors",
						"hover:border-ink-500 hover:bg-ember-500/10 hover:text-ember-200",
						"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ember-400",
					)}
				>
					<span className="text-ember-400">{CARD_ICON[c.name] ?? <Sparkles className="size-3.5" />}</span>
					{c.title}
				</button>
			))}
		</div>
	);
}

/**
 * The personal space's landing page: the greeting, the skill rail, then whatever the caller puts in `children` (the chat
 * composer, so typing here is exactly typing in a chat), then what the assistant did and is doing, at a glance.
 */
export function PersonalLanding({ children }: { children: React.ReactNode }) {
	const t = useT(M);
	const sessions = useStore((s) => s.sessions);
	const workspaces = useStore((s) => s.workspaces);
	const delegated = useStore((s) => s.assistant?.delegated);
	const pending = useStore((s) => s.assistant?.pending);
	const [overview, setOverview] = useState<Overview | null>(null);
	const [tasks, setTasks] = useState<AutomationTask[]>([]);
	const [cards, setCards] = useState<SkillCard[]>([]);
	const asking = useStar((s) => s.asking);

	const load = useCallback(async () => {
		const [o, a, s] = await Promise.all([
			pluginCall<Overview>("assistant", "overview"),
			pluginCall<{ tasks: AutomationTask[] }>("automations", "list"),
			pluginCall<SkillCard[]>("skills", "catalog"),
		]);
		if (o) setOverview(o);
		if (a) setTasks(a.tasks);
		if (s) setCards(s);
		// The "/" menu reads the store's command list, which is otherwise filled when a conversation opens.
		void refreshCommands();
	}, []);
	useEffect(() => {
		void load();
		void loadCenter({ once: true });
		const offA = onPluginChange("assistant", () => void load());
		const offB = onPluginChange("automations", () => void load());
		// Skills are added and switched off in Settings: the cards follow.
		const offC = onPluginChange("skills", () => void load());
		return () => {
			offA();
			offB();
			offC();
		};
	}, [load]);

	const runs = useMemo(() => delegatedRuns(sessions, delegated ?? new Set()), [sessions, delegated]);
	const projectOf = (workspaceId: string) => workspaces.find((w) => w.id === workspaceId)?.name ?? "";
	const row = (s: (typeof runs.running)[number], live: boolean) => (
		<li key={s.id}>
			<button type="button" onClick={() => void openSession(s.id)} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-ink-800/70">
				{live ? <span className="size-2 shrink-0 animate-breathe rounded-full bg-amber-400" /> : <span className="size-2 shrink-0 rounded-full bg-emerald-500/70" />}
				<span className="min-w-0 flex-1 truncate text-sm text-ink-100">{delegationTitle(s.name) || s.firstMessage}</span>
				<span className="shrink-0 font-mono text-xs text-ink-500">{projectOf(s.workspaceId)}</span>
				<ChevronRight className="size-3.5 shrink-0 text-ink-600" aria-label={t("open")} />
			</button>
		</li>
	);

	return (
		<div className="ambient @container flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6 @3xl:px-8 @3xl:py-10">
			<div className="mx-auto flex w-full max-w-4xl flex-col gap-8">
				{/* Above everything else: a run is blocked until the user answers. */}
				{pending && pending.length > 0 && (
					<Card icon={<CircleHelp className="size-4 text-amber-400" />} title={t("needsYou")}>
						<ul className="space-y-2">
							{pending.map((q) => {
								const s = sessions.find((x) => x.id === q.sessionId);
								return <QuestionRow key={q.id} q={q} project={projectOf(s?.workspaceId ?? "")} title={delegationTitle(s?.name) || s?.firstMessage || ""} />;
							})}
						</ul>
					</Card>
				)}
				{/* The way in is the composer, not a pitch: greeting, skill pills, then the same input a chat has. */}
				<div className="mx-auto w-full max-w-3xl pt-2 @3xl:pt-6">
					<div className="mb-2.5 flex justify-center">
						<HeroMark className="animate-pop" />
					</div>
					<h2 className="animate-rise text-center font-display text-lg font-semibold tracking-tight text-ink-100 [animation-delay:60ms]">{t("hello")}</h2>
					<p className="mt-1 animate-rise text-center text-xs leading-relaxed text-ink-500 [animation-delay:110ms]">{t("helloHint")}</p>
					<div className="mt-3.5 animate-rise [animation-delay:150ms]">
						<SkillRail
							cards={cards}
							onPick={(text) => {
								haptic("tap");
								// Into the composer, where the user can adjust it before sending rather than sending blind.
								useStore.setState({ editorText: { text, nonce: Date.now() } });
							}}
						/>
					</div>
					<div className="mt-2">{children}</div>
				</div>
				{/* Signing in is optional; the card is dismissible for good. See lib/center.ts. */}
				<CenterGuideCard />
				{/* The one and only ask for a star: shown at most once per machine, only after runs have actually
				    finished on a couple of different days, and never while a run is going. See lib/star.ts. */}
				{asking && <StarCard onAnswer={answerStar} />}
				{/* What already happened: quieter. */}
				<div className="grid gap-3 @2xl:grid-cols-2">
					<Card icon={<Flame className="size-4 text-ember-300" />} title={t("briefing")} hint={overview ? (overview.settings.enabled ? t("briefingOn", { time: overview.settings.time }) : t("briefingOff")) : undefined}>
						{overview?.briefing ? <pre className="max-h-64 overflow-y-auto font-sans text-sm leading-relaxed whitespace-pre-wrap text-ink-200">{overview.briefing.text}</pre> : <Empty text={t("noBriefing")} />}
					</Card>
					<Card icon={<Share2 className="size-4 text-ember-300" />} title={t("delegations")} hint={t("delegationsHint")}>
						{runs.running.length + runs.done.length === 0 ? (
							<Empty text={t("noDelegations")} />
						) : (
							<div className="space-y-2">
								{runs.running.length > 0 && (
									<div>
										<div className="px-2 pb-1 text-xs font-semibold tracking-wide text-ink-500">{t("running")}</div>
										<ul>{runs.running.map((s) => row(s, true))}</ul>
									</div>
								)}
								{runs.done.length > 0 && (
									<div>
										<div className="px-2 pb-1 text-xs font-semibold tracking-wide text-ink-500">{t("done")}</div>
										<ul>{runs.done.map((s) => row(s, false))}</ul>
									</div>
								)}
							</div>
						)}
					</Card>
					<Card icon={<Clock className="size-4 text-ember-300" />} title={t("automations")}>
						{tasks.length === 0 ? (
							<Empty text={t("noAutomations")} />
						) : (
							<ul className="space-y-1">
								{tasks.map((a) => (
									<li key={a.id} className="flex items-center gap-2 px-2 py-1">
										<span className="min-w-0 flex-1 truncate text-sm text-ink-100">{a.name}</span>
										{a.enabled && a.nextRunAt ? <span className="shrink-0 text-xs text-ink-500">{t("next", { at: new Date(a.nextRunAt).toLocaleString() })}</span> : <Badge>{t("paused")}</Badge>}
									</li>
								))}
							</ul>
						)}
					</Card>
				</div>
			</div>
		</div>
	);
}
