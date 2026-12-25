import { createPortal } from "react-dom";
import clsx from "clsx";
import { sessionSpace } from "../lib/spaces.ts";
import { ArrowUp, Brain, Check, ChevronDown, CornerDownRight, File as FileIcon, FileText, Folder as FolderIcon, ListEnd, Maximize2, Pencil, Plus, Search, Square, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type CommandInfo, type ImageContent, parseAskCommand, type ThinkingLevel, type ReferencedChat, type SessionSummary, withReferenceNote } from "@bambao/protocol";
import { isTouchPrimary } from "../lib/backend.ts";
import { haptic } from "../lib/haptics.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { Mentions, SlashCommands } from "./suggestions.tsx";
import { ChatChips, ChatSuggestions } from "./ChatRefs.tsx";
import { addChats, chatCandidates, chatTitle, chatTrigger, takeReferences } from "../lib/chat-refs.ts";
import { applySlash, slashTrigger } from "../lib/slash.ts";
import { type Attachment, AttachmentError, fileToAttachment, formatSize, isPicture, MAX_FILE_MB, MAX_FILES } from "../lib/attachments.ts";
import { fileToImage, ImageError, imageSrc, MAX_IMAGES } from "../lib/images.ts";
import { inputAt, rememberInput } from "../lib/inputHistory.ts";
import { loadDraft, NEW_CHAT_DRAFT, newChatDraft, saveDraft, switchDraft } from "../lib/drafts.ts";
import { aliasKey, type SendMode, setPrefs, usePrefs } from "../lib/prefs.ts";
import { useChoiceFor } from "../lib/choice.ts";
import { abortRun, openAskTab, openSettings, pluginCall, sendPrompt, setGoalCompose, setGoalObjective, setModel, setPermissionMode, setThinking, toast, useSessionPick, useSpace, useStore, materializeWorkspace } from "../lib/store.ts";
import { DefaultModelTag } from "./DefaultModelNote.tsx";
import { credentialKey, deviceTag, groupModels } from "../lib/device-models.ts";
import { sendAsk } from "../lib/ask.ts";
import { BACK_LAYER, useBackLayer } from "../lib/back.ts";
import { useIsMobile, useVisualViewport } from "../lib/viewport.ts";
import { ComposerSheet, isSheetSendChord } from "./ComposerSheet.tsx";
import { ContextLine, ContextMeter } from "./ContextMeter.tsx";
import { PickerPanel } from "./PickerPanel.tsx";
import { ModePicker } from "./ModePicker.tsx";
import { RunSettings } from "./RunSettings.tsx";
import { RuntimeMenu } from "./RuntimeMenu.tsx";
import { GoalBar } from "./GoalBar.tsx";
import { GoalToggle } from "./GoalToggle.tsx";
import { nextPermissionMode, PermissionPicker } from "./PermissionPicker.tsx";
import { VoiceButton } from "./VoiceButton.tsx";
import { usePopover } from "./TitleBar.tsx";
import { WorkspaceFolders } from "./WorkspaceFolders.tsx";
import { SessionChanges } from "./SessionChanges.tsx";
import { WorktreePanel } from "./WorktreePanel.tsx";
import { useSharedGrant } from "../lib/remotes.ts";
import { modesFor, settingsLocked } from "../lib/share.ts";

const M = defineMessages({
	zh: {
		placeholder: "向 Agent 下达任务，输入 / 查看命令",
		placeholderShort: "下达任务，/ 查看命令",
		placeholderStreaming: "回复中… 按“{mode}”发送  (Esc 中断)",
		placeholderViewOnly: "对方只给了你查看权限，不能在这里发消息",
		placeholderChoice: "也可以直接在这里回复，代替选择上面的选项",
		placeholderGoal: "要达成什么，做到什么程度算完成？例如：npm test 全绿后停",
		placeholderGoalEdit: "改写目标，发送即保存",
		goalEdit: "编辑目标",
		goalEditCancel: "取消编辑（Esc）",
		goalSave: "保存目标",
		sharedLocked: "共享会话：用的是对方的模型和设置，对方没有给你修改的权限",
		steer: "插队",
		followUp: "排队",
		steerHint: "在当前工具调用结束后立即插入",
		followUpHint: "等本轮结束后再发送",
		sendMode: "回复中发送时",
		sendModeTitle: "回复中发送：{mode}（点击更改）",
		sendAs: "发送（{mode}）",
		abort: "中断",
		send: "发送",
		needWorkspace: "请先选择工作区",
		pickModel: "选择模型",
		searchModel: "搜索模型或渠道…",
		alias: "设置显示别名",
		aliasFor: "{name} 的别名",
		aliasSave: "保存（留空则恢复原名）",
		aliasCancel: "取消",
		noModels: "没有可用模型",
		ownLogin: "自带登录",
		deviceOnline: "在线",
		deviceApiKey: "{name} 的 API key",
		deviceSubscription: "{name} 的订阅登录",
		addGateway: "去添加 AI 网关",
		thinking: "思考",
		vision: "视觉",
		effort: "思考力度",
		effortHint: "越高越深入，但更慢、更耗 token",
		off: "关闭",
		minimal: "极简",
		low: "低",
		medium: "中",
		high: "高",
		xhigh: "超高",
		max: "极限",
		attach: "添加",
		attachFiles: "添加文件或图片",
		addFolder: "添加文件夹到工作区",
		addFolderHint: "让智能体也能读写这个文件夹",
		removeImage: "移除图片",
		removeFile: "移除文件",
		filesTooMany: "一条消息最多 {n} 个文件",
		fileTooBig: "「{name}」超过 {n} MB，无法上传",
		filesTotal: "文件总大小不能超过 {n} MB",
		fileRead: "无法读取「{name}」",
		tooMany: "一条消息最多 {n} 张图片",
		badType: "只支持 PNG、JPEG、GIF、WebP 图片",
		tooBig: "图片超过 25 MB，请压缩后再试",
		badImage: "无法读取这张图片",
		noVision: "当前模型不支持图片，图片可能被忽略或报错，请换用带“视觉”标记的模型",
		dropHere: "松开即可添加文件或图片",
		expand: "放大输入",
		collapse: "收起",
	},
	en: {
		placeholder: "Give the agent a task, type / for commands",
		placeholderShort: "A task, or / for commands",
		placeholderStreaming: "Replying… sends as \"{mode}\"  (Esc to stop)",
		placeholderViewOnly: "The owner shared this chat for viewing only; you cannot send messages here.",
		placeholderChoice: "Or reply here instead of picking an option above",
		placeholderGoal: "What should be achieved, and when is it done? e.g. stop when npm test passes",
		placeholderGoalEdit: "Rewrite the goal; sending saves it",
		goalEdit: "Edit goal",
		goalEditCancel: "Cancel editing (Esc)",
		goalSave: "Save goal",
		sharedLocked: "Shared chat: it runs on the owner's models and settings, and they did not let you change them",
		steer: "Steer",
		followUp: "Queue",
		steerHint: "Insert right after the current tool call",
		followUpHint: "Send after this turn ends",
		sendMode: "When sending during a reply",
		sendModeTitle: "Sending during a reply: {mode} (click to change)",
		sendAs: "Send ({mode})",
		abort: "Stop",
		send: "Send",
		needWorkspace: "Choose a workspace first",
		pickModel: "Choose model",
		searchModel: "Search models or channels…",
		alias: "Set a display alias",
		aliasFor: "Alias for {name}",
		aliasSave: "Save (leave empty to restore the name)",
		aliasCancel: "Cancel",
		noModels: "No models available",
		ownLogin: "Own login",
		deviceOnline: "Online",
		deviceApiKey: "{name}'s API key",
		deviceSubscription: "{name}'s subscription",
		addGateway: "Add an AI gateway",
		thinking: "reasoning",
		vision: "vision",
		effort: "Thinking effort",
		effortHint: "Higher is deeper but slower and uses more tokens",
		off: "Off",
		minimal: "Minimal",
		low: "Low",
		medium: "Medium",
		high: "High",
		xhigh: "X-High",
		max: "Max",
		attach: "Add",
		attachFiles: "Add files or images",
		addFolder: "Add a folder to the workspace",
		addFolderHint: "Lets the agent read and edit that folder too",
		removeImage: "Remove image",
		removeFile: "Remove file",
		filesTooMany: "At most {n} files per message",
		fileTooBig: "\"{name}\" is over {n} MB and cannot be uploaded",
		filesTotal: "The files may not exceed {n} MB in total",
		fileRead: "Could not read \"{name}\"",
		tooMany: "At most {n} images per message",
		badType: "Only PNG, JPEG, GIF and WebP images are supported",
		tooBig: "That image is over 25 MB; shrink it and try again",
		badImage: "Could not read that image",
		noVision: "This model does not accept images, so they may be ignored or rejected. Pick a model marked \"vision\"",
		dropHere: "Drop to add images",
		expand: "Expand the composer",
		collapse: "Collapse",
	},
});

/**
 * The "/command" suggestions. Rendered twice: above the inline composer, and inside the expanded sheet — that one covers
 * the page, so the inline copy would sit behind it and typing "/" there showed nothing.
 */
/**
 * Attached pictures and documents, shown above the input. The expanded sheet renders the same strip: attachments are
 * shared state, so without it a file added in the inline composer would be invisible (and unremovable) there.
 */
function Attachments({
	docs,
	images,
	reading,
	onRemoveDoc,
	onRemoveImage,
	className,
}: {
	docs: Attachment[];
	images: ImageContent[];
	reading: number;
	onRemoveDoc: (index: number) => void;
	onRemoveImage: (index: number) => void;
	className?: string;
}) {
	const t = useT(M);
	return (
		<div className={clsx("flex flex-wrap gap-2", className)}>
			{docs.map((d, i) => (
				<div key={`d${i}`} className="flex h-16 max-w-56 items-center gap-2 rounded-lg border border-ink-700 bg-ink-950 py-1 pr-1.5 pl-2.5" title={d.name}>
					<FileText className="size-5 shrink-0 text-ember-300" />
					<span className="min-w-0">
						<span className="block truncate text-xs text-ink-200">{d.name}</span>
						<span className="block font-mono text-xs text-ink-500">{formatSize(d.size)}</span>
					</span>
					<button
						type="button"
						onClick={() => onRemoveDoc(i)}
						className="grid size-5 shrink-0 place-items-center rounded-full text-ink-400 hover:bg-rose-500 hover:text-white"
						title={t("removeFile")}
						aria-label={t("removeFile")}
					>
						<X className="size-3" />
					</button>
				</div>
			))}
			{images.map((img, i) => (
				<div key={i} className="group/thumb relative size-16 overflow-hidden rounded-lg border border-ink-700 bg-ink-950">
					<img src={imageSrc(img)} alt="" className="size-full object-cover" />
					<button
						type="button"
						onClick={() => onRemoveImage(i)}
						className="absolute top-0.5 right-0.5 grid size-5 place-items-center rounded-full bg-ink-950/80 text-ink-200 opacity-0 transition-opacity group-hover/thumb:opacity-100 nohover:opacity-100 hover:bg-rose-500 hover:text-white focus-visible:opacity-100"
						title={t("removeImage")}
						aria-label={t("removeImage")}
					>
						<X className="size-3" />
					</button>
				</div>
			))}
			{Array.from({ length: reading }, (_, i) => (
				<div key={`r${i}`} className="size-16 animate-pulse rounded-lg border hairline bg-ink-850" />
			))}
		</div>
	);
}

/** Below this width the settings row drops to icons: a phone, or a desktop chat column squeezed by side panels. */
const COMPACT_ROW_PX = 448;

/** Whether the element is narrower than the compact threshold (or the screen is a phone). */
function useCompactRow(ref: React.RefObject<HTMLElement | null>): boolean {
	const mobile = useIsMobile();
	const [narrow, setNarrow] = useState(false);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const ro = new ResizeObserver(([entry]) => setNarrow((entry?.contentRect.width ?? COMPACT_ROW_PX) < COMPACT_ROW_PX));
		ro.observe(el);
		return () => ro.disconnect();
	}, [ref]);
	return mobile || narrow;
}

function ModelPicker({ end = false, compact = false }: { end?: boolean; compact?: boolean }) {
	const t = useT(M);
	const models = useStore((s) => s.models);
	const gateways = useStore((s) => s.gateways);
	const current = useStore((s) => s.session?.model ?? s.draftModel);
	const locked = settingsLocked(useSharedGrant(useStore((s) => s.session?.id)));
	const { open, setOpen, ref } = usePopover();
	const [q, setQ] = useState("");
	const aliases = usePrefs((p) => p.modelAliases);
	/** `provider/id` of the model whose alias is being edited. */
	const [editing, setEditing] = useState<string | null>(null);
	const [draftAlias, setDraftAlias] = useState("");
	const saveAlias = (key: string) => {
		const next = { ...aliases };
		const v = draftAlias.trim();
		if (v) next[key] = v;
		else delete next[key];
		setPrefs({ modelAliases: next });
		setEditing(null);
	};
	/** Heading of a model group: the agent's own login, or the gateway the models come from. */
	const groupName = (provider: string) => (provider === "claude-code" || provider === "codex" || provider === "opencode" || provider === "acp" ? t("ownLogin") : (gateways.find((g) => g.id === provider)?.name ?? provider));
	const groups = useMemo(
		() => groupModels(models, q, (m) => `${groupName(m.provider)} ${m.provider} ${m.id} ${m.name} ${aliases[aliasKey(m.provider, m.id)] ?? ""}`),
		// biome-ignore lint/correctness/useExhaustiveDependencies: groupName only depends on gateways and the language
		[models, q, aliases, gateways],
	);
	const device = deviceTag(current, models);
	const info = current && models.find((m) => m.provider === current.provider && m.id === current.id);
	const label = current ? ((current && aliases[aliasKey(current.provider, current.id)]) || info?.name || current.id) : t("pickModel");
	const channel = current ? groupName(current.provider) : "";
	// Thinking effort lives in this popover; the bars on the button show the current level.
	const { levels: effortLevels, level: effortLevel } = useEffort();
	const effortList = effortLevels.filter((l) => l !== "off");
	const effortSteps = effortLevels.length > 1 ? effortList.length : 0;
	const effortLit = (effortList as ThinkingLevel[]).indexOf(effortLevel) + 1;

	return (
		<div ref={ref} className="min-w-0 max-w-full md:relative md:max-w-80">
			<button
				type="button"
				disabled={locked}
				onClick={() => setOpen(!open)}
				className={clsx(
					"flex w-full min-w-0 max-w-full items-center gap-1.5 rounded-lg px-2 py-1 text-xs transition-colors disabled:cursor-default",
					current ? "text-ink-300 enabled:hover:bg-ink-800 enabled:hover:text-ink-100" : "text-ink-400 underline decoration-dotted underline-offset-4 enabled:hover:bg-ink-800 enabled:hover:text-ink-100",
				)}
				title={locked ? t("sharedLocked") : current ? `${channel} / ${info?.name ?? current.id}
${current.provider}/${current.id}` : undefined}
			>
				<span className="min-w-0 truncate">{label}</span>
				{device && <span className="shrink-0 whitespace-nowrap rounded-md bg-ember-500/12 px-1.5 py-px text-[11px] text-ember-300">{device}</span>}
				<DefaultModelTag model={current} />
				{effortSteps > 0 && <EffortBars value={effortLit} total={effortSteps} />}
				{!end && <ChevronDown className="size-3 shrink-0 opacity-60" />}
			</button>
			{open && (
				<PickerPanel onClose={() => setOpen(false)} anchor={ref} align={end ? "end" : "start"} widthClass="w-[26rem]">
					<div className="flex shrink-0 items-center gap-2 border-b hairline px-3">
						<Search className="size-3.5 text-ink-500" />
						<input autoFocus={!isTouchPrimary()} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("searchModel")} className="w-full bg-transparent py-2.5 text-sm focus:outline-none" />
					</div>
					<div className="min-h-0 max-h-[min(20rem,45dvh)] overflow-y-auto py-1 max-md:max-h-none max-md:flex-1">
						{groups.length === 0 && (
							<div className="px-3.5 py-6 text-center text-sm text-ink-500">
								<p>{t("noModels")}</p>
								<button
									type="button"
									className="mt-2 text-ember-300 underline-offset-2 hover:underline"
									onClick={() => {
										setOpen(false);
										openSettings("gateways");
									}}
								>
									{t("addGateway")}
								</button>
							</div>
						)}
						{groups.map(({ key: provider, device: dev, models: list }) => (
							<div key={provider}>
								{dev ? (
									<div className="sticky top-0 z-10 mx-2 flex items-center gap-2 border-t hairline bg-pop px-1.5 pt-2.5 pb-1 text-xs font-semibold tracking-wide text-ink-500 backdrop-blur">
										<span className="size-2 shrink-0 rounded-full bg-moss-400" />
										<span className="min-w-0 truncate">{dev.name}</span>
										<span className="ml-auto shrink-0 font-normal">{t("deviceOnline")}</span>
									</div>
								) : (
									<div className="sticky top-0 z-10 bg-pop px-3.5 pt-2.5 pb-1 text-xs font-semibold tracking-wide text-ink-500 backdrop-blur">{groupName(provider)}</div>
								)}
								{list.map((m) => {
									const cred = credentialKey(m);
									const active = current?.provider === m.provider && current.id === m.id;
									const key = aliasKey(m.provider, m.id);
									const alias = aliases[key];
									if (editing === key) {
										return (
											<form
												key={m.id}
												className="flex items-center gap-1.5 px-3.5 py-1.5"
												onSubmit={(e) => {
													e.preventDefault();
													saveAlias(key);
												}}
											>
												<input
													autoFocus
													value={draftAlias}
													onChange={(e) => setDraftAlias(e.target.value)}
													onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setEditing(null))}
													placeholder={m.name}
													aria-label={t("aliasFor", { name: m.name })}
													className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-2 py-1 text-sm focus:border-ember-500 focus:outline-none"
												/>
												<button type="submit" className="rounded-md p-1 text-ember-300 hover:bg-ink-800" title={t("aliasSave")} aria-label={t("aliasSave")}>
													<Check className="size-4" />
												</button>
												<button type="button" onClick={() => setEditing(null)} className="rounded-md p-1 text-ink-400 hover:bg-ink-800" title={t("aliasCancel")} aria-label={t("aliasCancel")}>
													<X className="size-4" />
												</button>
											</form>
										);
									}
									return (
										<div key={m.id} className={clsx("group/model flex items-start", active ? "bg-ember-500/10 text-ember-200" : "text-ink-200 hover:bg-ink-800")}>
											<button
												type="button"
												onClick={() => {
													setOpen(false);
													void setModel({ provider: m.provider, id: m.id });
												}}
												title={`${m.name}
${m.provider}/${m.id}`}
												className="flex min-w-0 flex-1 items-start gap-2 py-1.5 pr-1 pl-3.5 text-left text-sm"
											>
												<span className="mt-0.5 w-3.5 shrink-0">{active && <Check className="size-3.5" />}</span>
												<span className="min-w-0 flex-1">
													{/* Long names wrap (two lines at most) instead of being cut off. */}
													<span className="line-clamp-2 break-all">{alias || m.name}</span>
													{alias && <span className="block truncate font-mono text-xs text-ink-500">{m.name}</span>}
												</span>
												<span className="mt-0.5 flex shrink-0 items-center gap-1.5">
													{cred && m.device && <span className="text-xs text-ink-500">{t(cred, { name: m.device.name })}</span>}
													{m.reasoning && <span className="font-mono text-xs text-sky-400">{t("thinking")}</span>}
													{m.vision && <span className="font-mono text-xs text-moss-400">{t("vision")}</span>}
													<span className="font-mono text-xs text-ink-600">{Math.round(m.contextWindow / 1000)}k</span>
												</span>
											</button>
											<button
												type="button"
												onClick={() => {
													setDraftAlias(alias ?? "");
													setEditing(key);
												}}
												className="mt-1 mr-2 shrink-0 rounded-md p-1 text-ink-500 opacity-0 transition-opacity hover:bg-ink-700 hover:text-ink-100 group-hover/model:opacity-100 focus-visible:opacity-100 max-md:opacity-100"
												title={t("alias")}
												aria-label={t("alias")}
											>
												<Pencil className="size-3" />
											</button>
										</div>
									);
								})}
							</div>
						))}
					</div>
					<div className="shrink-0 border-t hairline px-4 pt-3 pb-3.5">
						<EffortSlider />
					</div>
					{compact && (
						<div className="shrink-0">
							<ContextLine />
						</div>
					)}
				</PickerPanel>
			)}
		</div>
	);
}

/** Chevron beside the send button: what a message sent mid-reply does. The choice is remembered. */
/** The "+" button: add files or images, or add a folder to the current workspace. */
function AddMenu({ full, onPickFiles, onAddFolder, canFolder, children }: { full: boolean; onPickFiles: () => void; onAddFolder: () => void; canFolder: boolean; children: React.ReactNode }) {
	const t = useT(M);
	const { open, setOpen, ref } = usePopover();
	const item = "flex w-full items-start gap-2.5 px-3.5 py-2 text-left text-sm hover:bg-[rgb(var(--hair)/0.06)] disabled:opacity-40 disabled:hover:bg-transparent";
	return (
		<div ref={ref} className="shrink-0 md:relative">
			{children}
			<button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={t("attach")} title={t("attach")} className={clsx("grid size-8 place-items-center rounded-full text-ink-400 transition-colors hover:bg-ink-800 hover:text-ink-100 max-md:size-10", open && "bg-ink-800 text-ink-100")}>
				<Plus className={clsx("size-4 transition-transform", open && "rotate-45")} />
			</button>
			{open && (
				<PickerPanel onClose={() => setOpen(false)} anchor={ref} widthClass="w-72"><div className="py-1">
					<button type="button" disabled={full} className={item} onClick={() => (setOpen(false), onPickFiles())}>
						<FileIcon className="mt-0.5 size-4 shrink-0 text-ink-400" />
						<span className="text-ink-100">{t("attachFiles")}</span>
					</button>
					<button type="button" disabled={!canFolder} className={item} onClick={() => (setOpen(false), onAddFolder())}>
						<FolderIcon className="mt-0.5 size-4 shrink-0 text-ink-400" />
						<span className="min-w-0">
							<span className="block text-ink-100">{t("addFolder")}</span>
							<span className="block text-xs text-ink-500">{t("addFolderHint")}</span>
						</span>
					</button>
				</div>
				</PickerPanel>
			)}
		</div>
	);
}

function SendModePicker() {
	const t = useT(M);
	const mode = usePrefs((p) => p.sendMode);
	const { open, setOpen, ref } = usePopover();
	// On a phone the panel spans the screen above the button. Its nearest positioned ancestor is the narrow button group, so
	// anchoring left/right to it squeezed the text into a one-character column: position it against the viewport instead.
	const [above, setAbove] = useState(0);
	const [right, setRight] = useState(0);
	const options: { value: SendMode; icon: typeof ListEnd }[] = [
		{ value: "followUp", icon: ListEnd },
		{ value: "steer", icon: CornerDownRight },
	];
	return (
		<div ref={ref} className="md:relative">
			<button
				type="button"
				onClick={(e) => {
					const r = e.currentTarget.getBoundingClientRect();
					setAbove(window.innerHeight - r.top + 8);
					setRight(Math.max(8, window.innerWidth - r.right));
					setOpen(!open);
				}}
				className="grid h-8 w-5 place-items-center rounded-r-full border-l border-ink-950/15 bg-ink-100 text-ink-950 transition hover:opacity-85 max-md:h-10"
				title={t("sendModeTitle", { mode: t(mode) })}
				aria-label={t("sendMode")}
				aria-expanded={open}
			>
				<ChevronDown className="size-3" />
			</button>
			{open && createPortal(
				<div
					data-floating-menu
					style={{ "--above": `${above}px`, "--right": `${right}px` } as React.CSSProperties}
					className="fixed inset-x-3 bottom-[var(--above)] z-50 animate-rise overflow-hidden rounded-xl border border-ink-700 bg-pop sheen md:inset-x-auto md:right-[var(--right)] md:w-72"
				>
					<div className="px-3.5 pt-3 pb-1.5 text-sm font-medium text-ink-100">{t("sendMode")}</div>
					<div className="pb-1.5">
						{options.map(({ value, icon: Icon }) => (
							<button
								key={value}
								type="button"
								onClick={() => {
									setPrefs({ sendMode: value });
									setOpen(false);
								}}
								className={clsx("flex w-full items-start gap-2.5 px-3.5 py-2 text-left", mode === value ? "bg-ember-500/10" : "hover:bg-ink-800")}
							>
								<Icon className={clsx("mt-0.5 size-4 shrink-0", mode === value ? "text-ember-300" : "text-ink-400")} />
								<span className="min-w-0 flex-1">
									<span className={clsx("block text-sm", mode === value ? "text-ember-200" : "text-ink-100")}>{t(value)}</span>
									<span className="block text-xs text-ink-500">{t(value === "steer" ? "steerHint" : "followUpHint")}</span>
								</span>
								{mode === value && <Check className="mt-0.5 size-3.5 shrink-0 text-ember-300" />}
							</button>
						))}
					</div>
				</div>,
				document.body,
			)}
		</div>
	);
}

/** Signal-bar glyph: one bar per non-off level, lit up to the current one. */
function EffortBars({ value, total }: { value: number; total: number }) {
	const bars = Math.max(total, 1);
	return (
		<span className="flex h-3.5 items-end gap-[2px]" aria-hidden>
			{Array.from({ length: bars }, (_, i) => (
				<span key={i} className={clsx("w-[3px] rounded-[1px] transition-colors", i < value ? "bg-ember-400" : "bg-ink-600")} style={{ height: `${35 + (65 * (i + 1)) / bars}%` }} />
			))}
		</span>
	);
}

// Selectors must return a stable reference: a fresh [] per call makes zustand re-render forever.
const NO_LEVELS: ThinkingLevel[] = [];

/**
 * The thinking level on offer and the one chosen. An open chat answers for itself; a new chat that has no session yet
 * offers what its model (else its agent) supports and keeps the pick until the chat is made.
 */
function useEffort(): { levels: ThinkingLevel[]; level: ThinkingLevel } {
	const sessionLevels = useStore((s) => s.session?.availableThinkingLevels);
	const sessionLevel = useStore((s) => s.session?.thinkingLevel);
	const hasSession = useStore((s) => !!s.session);
	const draftModel = useStore((s) => s.draftModel);
	const draftThinking = useStore((s) => s.draftThinking);
	const models = useStore((s) => s.models);
	const runtimes = useStore((s) => s.runtimes);
	const agent = useStore((s) => s.draftAgentId);
	const preferred = useStore((s) => s.hostSettings?.defaultThinking);
	const gateways = useStore((s) => s.gateways);
	return useMemo(() => {
		if (hasSession) return { levels: sessionLevels ?? NO_LEVELS, level: sessionLevel ?? "off" };
		const info = draftModel ? models.find((m) => m.provider === draftModel.provider && m.id === draftModel.id) : undefined;
		const base = runtimes.find((r) => r.id === agent)?.capabilities.thinkingLevels ?? NO_LEVELS;
		// xhigh and max are opt-in per gateway model (the Center's thinking cap). A runtime that lists fixed levels
		// must not offer them for a model that did not opt in, nor before any model is picked.
		const gateway = draftModel ? gateways.find((g) => g.id === draftModel.provider) : undefined;
		const opted = gateway?.models.find((m) => m.id === draftModel?.id);
		const capped = !draftModel || gateway ? base.filter((l) => (l === "max" ? opted?.max : l === "xhigh" ? opted?.xhigh || opted?.max : true)) : base;
		const levels = info?.thinkingLevels ?? capped;
		const wanted = draftThinking ?? (preferred || "medium");
		return { levels, level: levels.includes(wanted) ? wanted : (levels.includes("medium") ? "medium" : (levels[0] ?? "off")) };
	}, [hasSession, sessionLevels, sessionLevel, draftModel, draftThinking, models, runtimes, agent, preferred, gateways]);
}

/** The thinking-effort slider; shown inside the model popover and in the expanded editor's effort popover. */
function EffortSlider() {
	const t = useT(M);
	const { levels, level } = useEffort();
	if (levels.length <= 1) return null;
	const index = Math.max(levels.indexOf(level), 0);
	const pos = (i: number) => (levels.length > 1 ? (i / (levels.length - 1)) * 100 : 0);
	return (
		<div>
			<div className="flex items-baseline justify-between">
				<span className="text-sm font-medium text-ink-100">{t("effort")}</span>
				<span className="font-mono text-xs text-ember-300">{t(level)}</span>
			</div>
			<p className="mt-0.5 text-xs text-ink-500">{t("effortHint")}</p>
			<div className="mx-3 mt-5">
				<div className="relative h-1.5 rounded-full bg-ink-800">
					<div className="effort-track absolute inset-y-0 left-0 rounded-full transition-all duration-300" style={{ width: `${pos(index)}%` }} />
					{levels.map((l, i) => (
						<button
							key={l}
							type="button"
							onClick={() => void setThinking(l)}
							style={{ left: `${pos(i)}%` }}
							className={clsx(
								"absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 transition-transform hover:scale-125",
								l === level ? "scale-125 border-ember-300 bg-ember-500 shadow-[0_0_0_4px_rgb(var(--glow)/0.2)]" : i <= index ? "border-ember-500 bg-ink-900" : "border-ink-600 bg-ink-900",
							)}
							aria-label={t(l)}
						/>
					))}
				</div>
				<div className="relative mt-2.5 h-4">
					{levels.map((l, i) => (
						<button
							key={l}
							type="button"
							onClick={() => void setThinking(l)}
							style={{ left: `${pos(i)}%` }}
							className={clsx("absolute -translate-x-1/2 text-xs whitespace-nowrap", l === level ? "font-medium text-ember-300" : "text-ink-500 hover:text-ink-200")}
						>
							{t(l)}
						</button>
					))}
				</div>
			</div>
		</div>
	);
}

function EffortPicker() {
	const t = useT(M);
	const { levels, level } = useEffort();
	const locked = settingsLocked(useSharedGrant(useStore((s) => s.session?.id)));
	const { open, setOpen, ref } = usePopover();
	if (levels.length <= 1) return null;

	const steps: ThinkingLevel[] = levels.filter((l) => l !== "off");
	const lit = steps.indexOf(level) + 1;

	return (
		<div ref={ref} className="shrink-0 md:relative">
			<button
				type="button"
				disabled={locked}
				onClick={() => setOpen(!open)}
				className={clsx("flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs transition-colors enabled:hover:bg-ink-800 disabled:cursor-default", "text-ink-400 enabled:hover:text-ink-200")}
				title={locked ? t("sharedLocked") : t("effort")}
			>
				<Brain className="size-3.5" />
				<EffortBars value={lit} total={steps.length} />
				<span className="@max-[40rem]:hidden">{t(level)}</span>
			</button>
			{open && (
				<div className="absolute bottom-full left-3 right-3 z-40 mb-2 md:right-0 md:left-auto md:w-80 animate-rise rounded-xl border border-ink-700 bg-pop px-4 pt-3.5 pb-3 sheen">
					<EffortSlider />
				</div>
			)}
		</div>
	);
}

/** Nonce of the last `editorText` a composer took in. */
let appliedEditorNonce = 0;

/** What the composer reads of the open conversation; none of it changes while a reply streams. */
const COMPOSER_FIELDS = ["id", "cwd", "worktree", "workspaceId", "preview", "isStreaming", "capabilities"] as const;

export function Composer({ newChat = false }: { newChat?: boolean }) {
	const t = useT(M);
	// A phone fits the long placeholder only on two lines, which makes the box taller than it needs to be.
	const narrow = useIsMobile();
	const rowRef = useRef<HTMLDivElement>(null);
	const compact = useCompactRow(rowRef);
	const session = useSessionPick(COMPOSER_FIELDS);
	const sharedGrant = useSharedGrant(session?.id);
	const viewOnly = sharedGrant?.level === "view";
	const mirrored = viewOnly;
	const home = useStore((s) => s.assistant?.home ?? null);
	// A blank chat in the assistant's home is personal whatever tab is selected: it must not offer a project chooser.
	const personalSpace = useSpace() === "personal" || (newChat && !!session && sessionSpace(session, home) === "personal");
	const commands = useStore((s) => s.commands);
	const editorText = useStore((s) => s.editorText);
	// The unsent text, pictures and files belong to the conversation on screen, not to this component (which is
	// rebuilt on some switches and kept on others): they are loaded from and saved to that conversation's draft. The
	// new-chat page is scoped to the workspace it is set up in, so one project's typing never lands in another's box.
	const draftPath = useStore((s) => s.draftWorkspace);
	const draftId = useStore((s) => (s.draftWorkspace ? s.workspaces.find((w) => w.path === s.draftWorkspace)?.id : undefined));
	// Open work chats, and the personal landing page (no workspace to choose), put the agent picker directly in the row.
	// The personal space's new-chat page: the landing composer, taller than a chat's.
	const landing = newChat && personalSpace;
	const agentDirect = landing || (!!session && !newChat && !personalSpace);
	const draftKey = newChat ? newChatDraft(session?.workspaceId || session?.cwd || draftId || draftPath || undefined) : session?.id ?? NEW_CHAT_DRAFT;
	const [text, setText] = useState(() => loadDraft(draftKey).text);
	const textRef = useRef(text);
	textRef.current = text;
	const [images, setImages] = useState<ImageContent[]>(() => loadDraft(draftKey).images);
	const [docs, setDocs] = useState<Attachment[]>(() => loadDraft(draftKey).docs);
	const [chats, setChats] = useState<ReferencedChat[]>(() => loadDraft(draftKey).chats ?? []);
	// ArrowUp history: position in the sent messages (-1: not browsing) and what was typed before browsing; per conversation too.
	const history = useRef(loadDraft(draftKey).history ?? { at: -1, draft: "" });
	const [shownKey, setShownKey] = useState(draftKey);
	if (shownKey !== draftKey) {
		// Another conversation while this component stays: keep what was typed with the one left, show the other's.
		const next = switchDraft(shownKey, draftKey, { text, images, docs, chats, history: history.current });
		history.current = next.history ?? { at: -1, draft: "" };
		setShownKey(draftKey);
		setText(next.text);
		setImages(next.images);
		setDocs(next.docs);
		setChats(next.chats ?? []);
	}
	// ArrowUp changes the text together with the history position, so saving on text changes keeps both.
	useEffect(() => saveDraft(shownKey, { text, images, docs, chats, history: history.current }), [shownKey, text, images, docs, chats]);
	const [reading, setReading] = useState(0);
	const [dragging, setDragging] = useState(false);
	const files = useRef<HTMLInputElement>(null);
	const [foldersOpen, setFoldersOpen] = useState(false);
	const workspaceInfo = useStore((s) => s.workspaces.find((w) => (s.session ? w.id === s.session.workspaceId : !!s.draftWorkspace && w.path === s.draftWorkspace)));
	const models = useStore((s) => s.models);
	const model = useStore((s) => s.session?.model ?? s.draftModel);
	const sendMode = usePrefs((p) => p.sendMode);
	const enterToSend = usePrefs((p) => p.enterToSend);
	const [cursor, setCursor] = useState(0);
	const ref = useRef<HTMLTextAreaElement>(null);
	const streaming = session?.isStreaming ?? false;
	const choosing = useChoiceFor(session?.id) !== undefined;
	// The composer writes a goal: the Goal switch is on (new) or the open goal is being rewritten (edit). Only in the chat it was set in.
	const goalCompose = useStore((s) => (s.goalCompose && s.goalCompose.sessionId === (s.session?.id ?? null) ? s.goalCompose.mode : null));
	const editingGoal = goalCompose === "edit" && !newChat;
	const newGoal = goalCompose === "new";
	const view = useStore((s) => s.view);
	const [expanded, setExpanded] = useState(false);
	const expandedRef = useRef<HTMLTextAreaElement>(null);
	/** The textarea being typed into: the expanded sheet covers the inline one. */
	const activeInput = () => (expanded ? expandedRef.current : ref.current);
	const collapse = () => {
		setExpanded(false);
		requestAnimationFrame(() => ref.current?.focus());
	};
	const sheet = useVisualViewport();
	const preparing = useStore((s) => s.pendingWorkspace !== null);
	const canSend = (!!text.trim() || images.length > 0 || docs.length > 0 || chats.length > 0) && reading === 0 && (session ? !session.preview : !!draftPath) && !preparing;

	// A view (settings, git, ...) is drawn under the sheet's portal: step aside rather than hide it.
	useEffect(() => {
		if (view !== "chat") setExpanded(false);
	}, [view]);
	// Esc and the button close the sheet on a desktop; on a phone the back gesture has to as well.
	useBackLayer(BACK_LAYER.sheet, expanded, collapse);

	useEffect(() => {
		// Each request fills one composer once; a composer built later (another conversation) must not apply it again.
		if (editorText && editorText.nonce > appliedEditorNonce) {
			appliedEditorNonce = editorText.nonce;
			const { images: attached, append } = editorText;
			const taken = takeReferences(editorText.text);
			const next = taken.text;
			const more = [...taken.chats, ...(editorText.chats ?? [])];
			if (more.length) setChats((cur) => addChats(cur, more));
			// A request that only adds references leaves what is typed alone.
			if (next || !(append || editorText.chats)) setText(append && textRef.current.trim() ? `${next}\n${textRef.current}` : next);
			if (attached?.length) setImages((cur) => [...cur, ...attached].slice(0, MAX_IMAGES));
			activeInput()?.focus();
		}
	}, [editorText]);

	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const fit = () => {
			el.style.height = "auto";
			el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
		};
		fit();
		// The first fit can run while the page is still laying out (a narrow box wraps the placeholder into several lines, and that
		// height then stuck until the first keystroke). Fit again whenever the box changes width and once the fonts are in.
		let width = el.clientWidth;
		const observer = new ResizeObserver(() => {
			if (el.clientWidth === width) return;
			width = el.clientWidth;
			fit();
		});
		observer.observe(el);
		void document.fonts?.ready.then(fit);
		return () => observer.disconnect();
	}, [text]);

	const [caret, setCaret] = useState(0);
	const slashQuery = slashTrigger(text, caret);
	const matches = useMemo(() => {
		if (slashQuery === undefined) return [];
		const q = slashQuery.toLowerCase();
		return commands.filter((c) => c.name.toLowerCase().includes(q)).slice(0, 8);
	}, [commands, slashQuery]);

	useEffect(() => setCursor(0), [slashQuery]);

	// @file mentions: `@query` right before the caret opens a workspace file list.
	const [mentionItems, setMentionItems] = useState<{ path: string; dir: boolean }[]>([]);
	const [mentionCursor, setMentionCursor] = useState(0);
	const [dismissed, setDismissed] = useState<string | null>(null);
	const mention = useMemo(() => {
		const m = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
		if (!m) return null;
		const query = m[2] ?? "";
		return { query, start: caret - query.length - 1 };
	}, [text, caret]);
	const mentionQuery = mention && dismissed !== `${mention.start}:${mention.query}` ? mention.query : undefined;
	const cwd = session?.cwd ?? draftPath ?? undefined;
	useEffect(() => {
		if (mentionQuery === undefined || !cwd) {
			setMentionItems([]);
			return;
		}
		let stale = false;
		const timer = setTimeout(() => {
			void pluginCall<{ items: { path: string; dir: boolean }[] }>("folder", "search", { query: mentionQuery, cwd })
				.then((res) => {
					if (stale) return;
					setMentionItems(res?.items ?? []);
					setMentionCursor(0);
				})
				.catch(() => !stale && setMentionItems([]));
		}, 80);
		return () => {
			stale = true;
			clearTimeout(timer);
		};
	}, [mentionQuery, cwd]);
	// `#`: other chats of this workspace, to be read by the agent.
	const sessions = useStore((s) => s.sessions);
	const [chatCursor, setChatCursor] = useState(0);
	const hash = useMemo(() => chatTrigger(text, caret), [text, caret]);
	const hashQuery = hash && dismissed !== `#${hash.start}:${hash.query}` ? hash.query : undefined;
	const chatItems = useMemo(
		() => (hashQuery === undefined ? [] : chatCandidates(sessions, { workspaceId: session?.workspaceId || draftId, currentId: session?.id, taken: chats }, hashQuery)),
		[sessions, hashQuery, session?.workspaceId, session?.id, draftId, chats],
	);
	useEffect(() => setChatCursor(0), [hashQuery]);
	// A view (settings, git, ...) is drawn in a modal that these popups out-rank, so they step aside instead of
	// floating over it. The sheet is a portal above both and closes with the view, so it keeps its own copies.
	const suggesting = view === "chat";
	const showMention = suggesting && mentionQuery !== undefined && mentionItems.length > 0;
	const showChats = suggesting && !showMention && chatItems.length > 0;
	const showCommands = suggesting && !showMention && !showChats && matches.length > 0;

	const pickMention = (item: { path: string; dir: boolean }) => {
		if (!mention) return;
		const quoted = /\s/.test(item.path) ? `"${item.path}"` : item.path;
		const token = `@${quoted}${item.dir ? "/" : " "}`;
		const next = text.slice(0, mention.start) + token + text.slice(caret);
		const pos = mention.start + token.length;
		setText(next);
		setCaret(pos);
		requestAnimationFrame(() => {
			const el = activeInput();
			if (!el) return;
			el.focus();
			el.setSelectionRange(pos, pos);
		});
	};

	const pickChat = (s: SessionSummary) => {
		if (!hash) return;
		const before = text.slice(0, hash.start);
		const pos = before.length;
		setText(before + text.slice(caret));
		setCaret(pos);
		setChats((cur) => addChats(cur, [{ id: s.id, title: chatTitle(s) }]));
		requestAnimationFrame(() => {
			const el = activeInput();
			if (!el) return;
			el.focus();
			el.setSelectionRange(pos, pos);
		});
	};

	const pickSlash = (c: CommandInfo) => {
		const next = applySlash(text, caret, c.name);
		setText(next.text);
		setCaret(next.caret);
		requestAnimationFrame(() => {
			const el = activeInput();
			if (!el) return;
			el.focus();
			el.setSelectionRange(next.caret, next.caret);
		});
	};

	/** Ends the dictation in progress (set by the mic button while it records or transcribes). */
	const cancelVoice = useRef<(() => void) | null>(null);

	/** Sends the draft; resolves false when nothing went out, so the expanded sheet only closes on a real send. */
	const submit = async (): Promise<boolean> => {
		const value = text.trim();
		if ((!value && !images.length && !docs.length && !chats.length) || reading > 0) return false;
		// /btw goes to the 问一下 panel; it never becomes a message of the conversation.
		const question = session && !session.preview && !images.length && !docs.length ? parseAskCommand(value) : undefined;
		if (question !== undefined && session) {
			rememberInput(value);
			cancelVoice.current?.();
			setText("");
			openAskTab();
			if (question && !(await sendAsk(question, session.id))) setText(value);
			return true;
		}
		// Rewriting the goal: sending saves the new objective; nothing goes to the agent until the next goal turn.
		if (editingGoal && session) {
			if (!value) return false;
			haptic("tap");
			if (!(await setGoalObjective(value))) return false;
			setGoalCompose(null);
			saveDraft(shownKey, { text: "", images, docs, chats });
			return true;
		}
		// The copy from the last visit is on screen and not followed yet; sending waits the moment until the real one is in.
		if (session?.preview) return false;
		if (!session && !draftPath) {
			toast(t("needWorkspace"), "warning");
			return false;
		}
		if (preparing) return false;
		// A folder picked for a chat with its own worktree has no chat yet: make it now. The message stays in the box until it exists.
		if (!session && !(await materializeWorkspace())) return false;
		const attached = images;
		const attachedDocs = docs;
		// A bare command ("/compact") would take the note as its argument: the chips wait for a real message.
		const attachedChats = /^\/\S+$/.test(value) ? [] : chats;
		rememberInput(value);
		history.current = { at: -1, draft: "" };
		// A dictation still running would write its last words back into the box that was just sent: end it first.
		cancelVoice.current?.();
		setText("");
		setImages([]);
		setDocs([]);
		if (attachedChats.length) setChats([]);
		const mode = session?.capabilities && !session.capabilities.steering ? "followUp" : sendMode;
		haptic("tap");
		// With the Goal switch on, the message is the objective of a new goal (the same as typing /goal before it).
		const asGoal = newGoal && !!value && !value.startsWith("/");
		const ok = await sendPrompt(withReferenceNote(asGoal ? `/goal ${value}` : value, attachedChats), streaming ? mode : undefined, attached, attachedDocs);
		if (ok && asGoal) setGoalCompose(null);
		if (!ok) {
			// This composer may be gone by now (the pending echo swaps the new-chat page for the chat): keep it as the draft too.
			saveDraft(shownKey, { text: value, images: attached, docs: attachedDocs, chats });
			setText(value);
			setImages(attached);
			setDocs(attachedDocs);
			setChats(chats);
		} else {
			// Went out: the sent text must not stay behind as this conversation's draft, or reopening it (or opening another
			// new chat in the same workspace) would show the message again. Explicit, because this composer is typically
			// unmounted by the pending echo before its save effect runs with the emptied box.
			saveDraft(shownKey, { text: "", images: [], docs: [], chats: attachedChats.length ? [] : chats });
		}
		return ok;
	};

	/**
	 * Add picked, pasted or dropped files. Pictures go to the model as pictures (when the agent takes them); everything else
	 * (Word, Excel, PowerPoint, PDF, text, HTML, ...) is uploaded to a temporary folder and the model gets its path.
	 * What cannot be added is reported; the rest still go in.
	 */
	const addFiles = async (list: File[]) => {
		if (!list.length) return;
		const takesImages = session?.capabilities ? session.capabilities.images : true;
		const pictures = list.filter((f) => takesImages && isPicture(f));
		const documents = list.filter((f) => !pictures.includes(f));

		const room = MAX_IMAGES - images.length;
		if (pictures.length > Math.max(room, 0)) toast(t("tooMany", { n: MAX_IMAGES }), "warning");
		const docRoom = MAX_FILES - docs.length;
		if (documents.length > Math.max(docRoom, 0)) toast(t("filesTooMany", { n: MAX_FILES }), "warning");
		const takePictures = pictures.slice(0, Math.max(room, 0));
		const takeDocs = documents.slice(0, Math.max(docRoom, 0));
		if (!takePictures.length && !takeDocs.length) return;

		setReading((n) => n + takePictures.length + takeDocs.length);
		for (const file of takePictures) {
			try {
				const image = await fileToImage(file);
				setImages((cur) => (cur.length < MAX_IMAGES ? [...cur, image] : cur));
			} catch (err) {
				const reason = err instanceof ImageError ? err.reason : "decode";
				toast(t(reason === "type" ? "badType" : reason === "size" ? "tooBig" : "badImage"), "error");
			} finally {
				setReading((n) => n - 1);
			}
		}
		let bytes = docs.reduce((sum, d) => sum + d.size, 0);
		for (const file of takeDocs) {
			try {
				const doc = await fileToAttachment(file, bytes);
				bytes += doc.size;
				setDocs((cur) => (cur.length < MAX_FILES ? [...cur, doc] : cur));
			} catch (err) {
				const reason = err instanceof AttachmentError ? err.reason : "read";
				toast(reason === "size" ? t("fileTooBig", { name: file.name, n: MAX_FILE_MB }) : reason === "total" ? t("filesTotal", { n: MAX_FILE_MB }) : t("fileRead", { name: file.name }), "error");
			} finally {
				setReading((n) => n - 1);
			}
		}
	};

	const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
		const pasted = [...e.clipboardData.files];
		if (!pasted.length) return;
		// Screenshots arrive as files with no text; leave ordinary text pastes alone.
		e.preventDefault();
		void addFiles(pasted);
	};

	const lacksVision = images.length > 0 && Boolean(model) && models.find((m) => m.provider === model?.provider && m.id === model.id)?.vision === false;

	const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.key === "Tab" && e.shiftKey) {
			e.preventDefault();
			const { session: s, draftPermission } = useStore.getState();
			const current = s?.permissionMode ?? draftPermission;
			const next = nextPermissionMode(current, modesFor(sharedGrant));
			if (next !== current) void setPermissionMode(next);
			return;
		}
		if (showMention && !e.nativeEvent.isComposing) {
			if (e.key === "ArrowDown" || e.key === "ArrowUp") {
				e.preventDefault();
				setMentionCursor((c) => (c + (e.key === "ArrowDown" ? 1 : mentionItems.length - 1)) % mentionItems.length);
				return;
			}
			if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
				const pick = mentionItems[mentionCursor];
				if (pick) {
					e.preventDefault();
					pickMention(pick);
					return;
				}
			}
			if (e.key === "Escape" && mention) {
				e.preventDefault();
				setDismissed(`${mention.start}:${mention.query}`);
				return;
			}
		}
		if (showChats && !e.nativeEvent.isComposing) {
			if (e.key === "ArrowDown" || e.key === "ArrowUp") {
				e.preventDefault();
				setChatCursor((c) => (c + (e.key === "ArrowDown" ? 1 : chatItems.length - 1)) % chatItems.length);
				return;
			}
			if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
				const pick = chatItems[chatCursor];
				if (pick) {
					e.preventDefault();
					pickChat(pick);
					return;
				}
			}
			if (e.key === "Escape" && hash) {
				e.preventDefault();
				setDismissed(`#${hash.start}:${hash.query}`);
				return;
			}
		}
		if (showCommands) {
			if (e.key === "ArrowDown" || e.key === "ArrowUp") {
				e.preventDefault();
				setCursor((c) => (c + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
				return;
			}
			if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
				const pick = matches[cursor];
				// A command typed out in full sends; anything less is completed first.
				if (pick && pick.name !== slashQuery) {
					e.preventDefault();
					pickSlash(pick);
					return;
				}
			}
		}
		if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
			const h = history.current;
			const browsing = h.at >= 0 && text === inputAt(h.at);
			let next: string | undefined;
			if (e.key === "ArrowUp" && (browsing || !text)) {
				const at = browsing ? h.at + 1 : 0;
				const found = inputAt(at);
				if (found !== undefined) {
					history.current = { at, draft: browsing ? h.draft : text };
					next = found;
				} else if (browsing) next = text; // already at the oldest
			} else if (e.key === "ArrowDown" && browsing) {
				const at = h.at - 1;
				history.current = { at, draft: h.draft };
				next = at < 0 ? h.draft : inputAt(at);
			}
			if (next !== undefined) {
				e.preventDefault();
				setText(next);
				requestAnimationFrame(() => ref.current?.setSelectionRange(next.length, next.length));
				return;
			}
		}
		// Esc leaves goal editing (and puts the box back to empty) before anything else.
		if (e.key === "Escape" && editingGoal && !e.nativeEvent.isComposing) {
			e.preventDefault();
			setGoalCompose(null);
			return;
		}
		// Esc leaves the expanded sheet first; while a reply is running it still stops that instead.
		if (e.key === "Escape" && expanded && !streaming) {
			e.preventDefault();
			collapse();
			return;
		}
		// Enter only sends when the user asked for it (the default on desktop). On a phone Enter breaks the line and the
		// send button sends, which is what touch keyboards expect.
		if (e.key === "Enter" && !e.shiftKey && (enterToSend || (expanded && isSheetSendChord(e))) && !e.nativeEvent.isComposing) {
			e.preventDefault();
			void submit().then((sent) => sent && setExpanded(false));
		}
		if (e.key === "Escape" && streaming) {
			e.preventDefault();
			void abortRun();
		}
	};

	// Dictation lands where the cursor was, spaced from what is already typed.
	// While speaking, drafts replace one another between `before` and `after`, captured when the take began.
	const dictation = useRef<{ before: string; after: string } | null>(null);
	const insertDictation = (spoken: string, final: boolean) => {
		// Whichever box is on screen: with the sheet open this used to read the inline one and land at its caret.
		const el = activeInput();
		if (!dictation.current) {
			if (!spoken) return;
			const current = textRef.current;
			const at = Math.min(el?.selectionStart ?? current.length, current.length);
			dictation.current = { before: current.slice(0, at), after: current.slice(at) };
		}
		const { before, after } = dictation.current;
		const glue = spoken && before && !/\s$/.test(before) && !/^[\u3000-\u9fff\uff00-\uffef]/.test(spoken) ? " " : "";
		setText(`${before}${glue}${spoken}${after}`);
		if (final) {
			dictation.current = null;
			el?.focus();
		}
	};

	return (
		<div
			data-composer
			className="chat-col relative mx-auto w-full px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-5 md:pb-5"
			onDragOver={(e) => {
				if (![...e.dataTransfer.types].includes("Files")) return;
				e.preventDefault();
				setDragging(true);
			}}
			onDragLeave={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
			}}
			onDrop={(e) => {
				setDragging(false);
				if (![...e.dataTransfer.types].includes("Files")) return;
				e.preventDefault();
				void addFiles([...e.dataTransfer.files]);
			}}
		>
			{showMention && (
				<div className="absolute right-3 bottom-full left-3 z-30 mb-2 animate-rise overflow-hidden rounded-xl border border-ink-700 bg-pop sheen md:right-5 md:left-5">
					<Mentions items={mentionItems} cursor={mentionCursor} onPick={pickMention} onHover={setMentionCursor} />
				</div>
			)}

			{showChats && (
				<div className="absolute right-3 bottom-full left-3 z-30 mb-2 animate-rise overflow-hidden rounded-xl border border-ink-700 bg-pop sheen md:right-5 md:left-5">
					<ChatSuggestions items={chatItems} cursor={chatCursor} onPick={pickChat} onHover={setChatCursor} />
				</div>
			)}

			{showCommands && (
				<div className="absolute right-3 bottom-full left-3 z-30 mb-2 animate-rise overflow-hidden rounded-xl border border-ink-700 bg-pop sheen md:right-5 md:left-5">
					<SlashCommands items={matches} cursor={cursor} onPick={pickSlash} />
				</div>
			)}

			{session?.worktree ? <WorktreePanel /> : <SessionChanges />}
			<div
				className={clsx(
					"@container rounded-[22px] border bg-pop shadow-[0_2px_12px_rgb(0_0_0/0.08)] transition-[border-color,box-shadow]",
					streaming && !dragging ? "composer-beam" : "border-ink-700 focus-within:border-ink-500 focus-within:shadow-[0_0_0_4px_rgb(var(--hair)/0.06)]",
					dragging && "border-ember-400 ring-2 ring-ember-500/30",
				)}
			>
				{/* The goal is the first line inside the box, so the box's own top edge never cuts across it. */}
				{!newChat && <GoalBar />}
				{dragging && <div className="px-4 pt-3 text-xs text-ember-300">{t("dropHere")}</div>}
				{(images.length > 0 || docs.length > 0 || reading > 0) && (
					<Attachments
						docs={docs}
						images={images}
						reading={reading}
						onRemoveDoc={(i) => setDocs((cur) => cur.filter((_, j) => j !== i))}
						onRemoveImage={(i) => setImages((cur) => cur.filter((_, j) => j !== i))}
						className="px-3 pt-3"
					/>
				)}
				<ChatChips chats={chats} onRemove={(id) => setChats((cur) => cur.filter((c) => c.id !== id))} className="px-3 pt-3" />
				{lacksVision && <div className="px-4 pt-2 text-xs text-ember-300">{t("noVision")}</div>}
				{editingGoal && (
					<div className="px-4 pt-2.5">
						<span className="inline-flex h-6 items-center gap-1.5 rounded-md bg-ember-500/14 pr-1 pl-2 text-xs font-medium text-ember-200">
							<Pencil className="size-3" />
							{t("goalEdit")}
							<button
								type="button"
								onClick={() => setGoalCompose(null)}
								title={t("goalEditCancel")}
								aria-label={t("goalEditCancel")}
								className="grid size-4 place-items-center rounded text-ember-300 hover:bg-ember-500/20"
							>
								<X className="size-3" />
							</button>
						</span>
					</div>
				)}
				<div className="flex items-end gap-1 px-2 py-1.5">
					<div className="flex h-12 items-center">
					<AddMenu full={images.length + reading >= MAX_IMAGES && docs.length + reading >= MAX_FILES} onPickFiles={() => files.current?.click()} onAddFolder={() => setFoldersOpen(true)} canFolder={!!workspaceInfo || !newChat}>
						<input
							ref={files}
							type="file"
							multiple
							className="hidden"
							onChange={(e) => {
								const list = [...(e.target.files ?? [])];
								void addFiles(list).finally(() => {
									e.target.value = "";
								});
							}}
						/>
					</AddMenu>
					</div>
					<div className="min-w-0 flex-1">
				<div className="group/ta relative">
								<textarea
					ref={ref}
					autoFocus={window === window.top && !isTouchPrimary()}
					value={text}
					onChange={(e) => {
						setText(e.target.value);
						setCaret(e.target.selectionStart);
					}}
					onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
					onKeyDown={onKeyDown}
					onPaste={onPaste}
					rows={1}
					disabled={mirrored}
					placeholder={viewOnly ? t("placeholderViewOnly") : editingGoal ? t("placeholderGoalEdit") : newGoal ? t("placeholderGoal") : choosing ? t("placeholderChoice") : streaming ? t("placeholderStreaming", { mode: t(sendMode) }) : narrow ? t("placeholderShort") : t("placeholder")}
					className={clsx("block max-h-64 w-full resize-none bg-transparent pt-[7.5px] pb-[12.5px] pr-1 pl-1 text-lg text-ink-100 placeholder:text-ink-500 focus:outline-none", landing && "min-h-[clamp(6.5rem,20vh,10rem)]")}
				/>
				</div>
					</div>
					<div className="flex h-12 items-center">
					<div className="flex shrink-0 items-center gap-1">
						<button type="button" onClick={() => setExpanded(true)} className="tap-press grid size-8 place-items-center rounded-lg text-ink-500 transition hover:bg-ink-800 hover:text-ink-100 max-md:size-10" title={t("expand")} aria-label={t("expand")}>
							<Maximize2 className="size-4" />
						</button>
						<VoiceButton onText={insertDictation} cancelRef={cancelVoice} />
						{streaming && (
							<button
							type="button"
							onClick={() => {
								haptic("tap");
								void abortRun();
							}}
							className="tap-press grid size-8 animate-pop place-items-center rounded-lg bg-ink-800 text-ink-200 hover:bg-ink-700 max-md:size-10" aria-label={t("abort")} title={t("abort")}>
								<Square className="size-3.5 fill-current" />
							</button>
						)}
							{canSend && (
						<div className="flex animate-pop items-stretch">
							<button
								type="button"
								onClick={() => void submit()}
								title={editingGoal ? t("goalSave") : session ? (streaming ? t("sendAs", { mode: t(sendMode) }) : undefined) : t("needWorkspace")}
								className={clsx(
									"tap-press grid h-8 place-items-center transition max-md:h-10",
									streaming ? "bg-ink-100 text-ink-950 hover:opacity-85" : "bg-ember-500 text-white hover:bg-ember-400",
									streaming ? "w-8 rounded-l-full max-md:w-10" : "w-8 rounded-full max-md:w-10",
								)}
								aria-label={t("send")}
							>
								{editingGoal ? <Check className="size-4" strokeWidth={2.5} /> : streaming ? (sendMode === "steer" ? <CornerDownRight className="size-4" strokeWidth={2.5} /> : <ListEnd className="size-4" strokeWidth={2.5} />) : <ArrowUp className="size-4" strokeWidth={2.5} />}
							</button>
							{streaming && <SendModePicker />}
						</div>
							)}
					</div>
					</div>
				</div>
			</div>
				{/* Settings and status live under the box, so the box itself stays a plain writing area. */}
				<div ref={rowRef} className="@container mt-1.5 flex min-w-0 items-center gap-1 px-2">
					{/* On a phone both sides must fit one row: each keeps a minimum and truncates its own text instead of overlapping. */}
					<div className="flex min-w-[5.5rem] flex-1 items-center gap-0.5">
						{/* An open chat, and the personal space's new chat, have only the agent to set (no workspace to choose), so the agent
						    picker itself sits here; a phone keeps the run settings, which also hold the mode. */}
						{agentDirect ? (
							<>
								{compact ? <RunSettings newChat={newChat} personal={personalSpace} compact /> : <RuntimeMenu mode={newChat ? "draft" : "session"} footer />}
							</>
						) : (
							(newChat || session) && <RunSettings newChat={newChat} personal={personalSpace} compact={compact} />
						)}
						{/* Too tight on a phone: there the mode stays inside the run settings. */}
						{!compact && <ModePicker />}
						{!viewOnly && <GoalToggle compact={compact} />}
					</div>
					<div className="flex min-w-0 shrink items-center gap-x-0.5">
						<ModelPicker end compact={compact} />
						<PermissionPicker end iconOnly={compact} />
						<ContextMeter />
					</div>
				</div>

			{foldersOpen && workspaceInfo && <WorkspaceFolders existing={workspaceInfo} onClose={() => setFoldersOpen(false)} />}

			{/* The expanded editor owns only layout; the draft, suggestions and actions stay here so both boxes agree. It
			    follows the visual viewport so a phone keyboard cannot cover the suggestions at its bottom. */}
			{expanded && (
				<ComposerSheet
					value={text}
					onChange={(v, c) => {
						setText(v);
						setCaret(c);
					}}
					onCaret={setCaret}
					onKeyDown={onKeyDown}
					onPaste={onPaste}
					textareaRef={expandedRef}
					placeholder={editingGoal ? t("placeholderGoalEdit") : newGoal ? t("placeholderGoal") : choosing ? t("placeholderChoice") : streaming ? t("placeholderStreaming", { mode: t(sendMode) }) : t("placeholder")}
					attachments={
						images.length > 0 || docs.length > 0 || chats.length > 0 || reading > 0 ? (
							<>
								{(images.length > 0 || docs.length > 0 || reading > 0) && (
									<Attachments
										docs={docs}
										images={images}
										reading={reading}
										onRemoveDoc={(i) => setDocs((cur) => cur.filter((_, j) => j !== i))}
										onRemoveImage={(i) => setImages((cur) => cur.filter((_, j) => j !== i))}
										className="px-4 py-2.5 md:px-5"
									/>
								)}
								<ChatChips chats={chats} onRemove={(id) => setChats((cur) => cur.filter((c) => c.id !== id))} className="px-4 py-2.5 md:px-5" />
							</>
						) : undefined
					}
					suggestions={
						showMention ? (
							<div className="max-h-56 shrink-0 overflow-y-auto border-t hairline">
								<Mentions items={mentionItems} cursor={mentionCursor} onPick={pickMention} onHover={setMentionCursor} />
							</div>
						) : showChats ? (
							<div className="max-h-56 shrink-0 overflow-y-auto border-t hairline">
								<ChatSuggestions items={chatItems} cursor={chatCursor} onPick={pickChat} onHover={setChatCursor} />
							</div>
						) : showCommands ? (
							<div className="max-h-56 shrink-0 overflow-y-auto border-t hairline">
								<SlashCommands items={matches} cursor={cursor} onPick={pickSlash} />
							</div>
						) : undefined
					}
					tools={<VoiceButton onText={insertDictation} cancelRef={cancelVoice} />}
					toolbar={
						<>
							<ModelPicker />
							<EffortPicker />
							<PermissionPicker />
							<ModePicker />
						</>
					}
					onFiles={(list) => void addFiles(list)}
					enterToSend={enterToSend}
					canSend={canSend}
					sendIcon={streaming ? (sendMode === "steer" ? <CornerDownRight className="size-4" strokeWidth={2.5} /> : <ListEnd className="size-4" strokeWidth={2.5} />) : undefined}
					sendTitle={streaming ? t("sendAs", { mode: t(sendMode) }) : undefined}
					streaming={streaming}
					onSend={() => void submit().then((sent) => sent && setExpanded(false))}
					onClose={collapse}
					viewport={sheet}
				/>
			)}
		</div>
	);
}
