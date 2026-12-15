// Settings › 默认模型: one global default model, and for each place that picks a model on its own (new chats, group
// members, subagents, automations, side questions, the pet's observation, the studio) either "follow the default" or a
// model of its own. Places read this on the server; nothing here changes chats or members that already name a model.
import { Check, ChevronDown, Search } from "lucide-react";
import { useMemo, useState } from "react";
import clsx from "clsx";
import type { DefaultModelSurface, ModelInfo, ModelRef } from "@bambao/protocol";
import { defineMessages, useT } from "../lib/i18n.ts";
import { updateHostSettings, useStore } from "../lib/store.ts";
import { DefaultThinkingRow, Row, Section } from "./SettingsView.tsx";
import { usePopover } from "./TitleBar.tsx";
import { PageHeader } from "./ui.tsx";

const M = defineMessages({
	zh: {
		title: "默认模型",
		subtitle: "没有单独指定模型的地方，都会用这里的模型。",
		globalSection: "全局默认模型",
		globalRow: "默认使用的模型",
		globalHint: "新对话、群组成员、子智能体等没有单独选择时，用它。",
		unset: "未设置",
		unsetOption: "不设置，保持原来的行为",
		placesSection: "各处使用的模型",
		follow: "跟随默认模型",
		restore: "恢复跟随",
		search: "搜索模型或渠道…",
		none: "没有可选的模型",
		order: "顺序：这一处单独指定的模型，其次是全局默认模型。已有的对话和成员里单独选过的模型不受影响。",
		newChat: "新对话",
		newChatHint: "点「新对话」时预选的模型（PI）",
		groups: "群组成员",
		groupsHint: "群组里没有单独指定模型的成员",
		subagents: "子智能体",
		subagentsHint: "没写模型的子智能体；原来是沿用父对话的模型",
		automations: "自动化与流程",
		automationsHint: "定时任务、流程里没选模型的步骤",
		ask: "侧问",
		askHint: "对话旁边快速提问",
		observe: "八宝观察",
		observeHint: "观察屏幕、总结习惯，用小模型更省",
		studio: "创作工作台",
		studioHint: "小说、漫画、视频、发布",
		scope: "只影响「{place}」里没有单独指定模型的地方。",
		ownLogin: "智能体自带登录",
	},
	en: {
		title: "Default models",
		subtitle: "Anywhere that does not name its own model uses the one chosen here.",
		globalSection: "Global default model",
		globalRow: "Model used by default",
		globalHint: "Used by new chats, group members, subagents and the rest when they pick none.",
		unset: "Not set",
		unsetOption: "Not set, keep the old behavior",
		placesSection: "Model for each place",
		follow: "Follow the default model",
		restore: "Follow again",
		search: "Search models or channels…",
		none: "No models available",
		order: "Order: the model set for that place, then the global default. Chats and members that already chose a model are not affected.",
		newChat: "New chats",
		newChatHint: "The model preselected when you start a new chat (PI)",
		groups: "Group members",
		groupsHint: "Members of a group that have no model of their own",
		subagents: "Subagents",
		subagentsHint: "Subagents that name no model; they used to take the parent chat's model",
		automations: "Automations and flows",
		automationsHint: "Scheduled tasks and flow steps with no model chosen",
		ask: "Side questions",
		askHint: "Quick questions beside a chat",
		observe: "Pet observation",
		observeHint: "Watching the screen and summarizing habits; a small model is cheaper",
		studio: "Studio",
		studioHint: "Novels, comics, video and publishing",
		scope: "Only affects what in \"{place}\" has no model of its own.",
		ownLogin: "The agent's own login",
	},
});

const PLACES: Exclude<DefaultModelSurface, "global">[] = ["newChat", "groups", "subagents", "automations", "ask", "observe", "studio"];

const keyOf = (m: ModelRef) => `${m.provider}/${m.id}`;

interface ModelChoiceProps {
	value: ModelRef | undefined;
	onChange: (model: ModelRef | undefined) => void;
	/** The first row: what leaving it unset means ("follow the default model" or "not set"). */
	unsetLabel: string;
	/** The label of the first list row, when it needs more words than the chip; defaults to `unsetLabel`. */
	unsetRow?: string;
	/** The model that leaving it unset ends up with, shown beside the first row. */
	unsetHint?: string;
	/** Short note under the list, e.g. what the choice affects. */
	footer?: string;
}

/** A chip that opens a searchable list of models grouped by channel, with the "unset" row on top. */
export function ModelChoice({ value, onChange, unsetLabel, unsetRow, unsetHint, footer }: ModelChoiceProps) {
	const t = useT(M);
	const models = useStore((s) => s.models);
	const gateways = useStore((s) => s.gateways);
	const { open, setOpen, ref } = usePopover();
	const [q, setQ] = useState("");

	const groupName = (provider: string) => (provider === "claude-code" || provider === "codex" || provider === "opencode" || provider === "acp" ? t("ownLogin") : (gateways.find((g) => g.id === provider)?.name ?? provider));
	const groups = useMemo(() => {
		const needle = q.trim().toLowerCase();
		const map = new Map<string, ModelInfo[]>();
		for (const m of models) {
			if (needle && !`${m.provider} ${m.id} ${m.name}`.toLowerCase().includes(needle)) continue;
			map.set(m.provider, [...(map.get(m.provider) ?? []), m]);
		}
		return [...map.entries()];
	}, [models, q]);

	const info = value && models.find((m) => m.provider === value.provider && m.id === value.id);
	const pick = (m: ModelRef | undefined) => {
		onChange(m);
		setOpen(false);
		setQ("");
	};
	return (
		<div ref={ref} className="relative">
			<button
				type="button"
				onClick={() => setOpen(!open)}
				aria-expanded={open}
				className={clsx("inline-flex h-8 max-w-72 items-center gap-2 rounded-lg border px-2.5 text-xs transition-colors", value ? "border-ink-700 bg-ink-850 text-ink-100" : "border-dashed border-ink-700 text-ink-400", open && "border-ember-500")}
			>
				{value && <span className="size-1.5 shrink-0 rounded-full bg-ember-400" />}
				<span className="truncate">{value ? `${groupName(value.provider)} · ${info?.name ?? value.id}` : unsetLabel}</span>
				<ChevronDown className="size-3.5 shrink-0 text-ink-400" />
			</button>
			{open && (
				<div className="absolute right-0 z-40 mt-2 w-[22rem] max-w-[calc(100vw-2rem)] animate-rise overflow-hidden rounded-xl border border-ink-700 bg-pop sheen max-md:fixed max-md:inset-x-3 max-md:top-auto max-md:right-auto max-md:bottom-3 max-md:mt-0 max-md:w-auto max-md:max-w-none">
					<div className="flex items-center gap-2 border-b hairline px-3 py-2.5 text-ink-500">
						<Search className="size-4 shrink-0" />
						<input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search")} className="min-w-0 flex-1 bg-transparent text-sm text-ink-100 outline-none placeholder:text-ink-500" />
					</div>
					<div className="max-h-72 overflow-y-auto py-1 max-md:max-h-[55vh]">
						<button type="button" onClick={() => pick(undefined)} className="flex w-full items-center gap-2 border-b hairline px-3.5 py-2.5 text-left text-sm hover:bg-ink-800">
							<span className="w-3.5">{!value && <Check className="size-3.5 text-ember-300" />}</span>
							<span>{unsetRow ?? unsetLabel}</span>
							{unsetHint && <span className="ml-auto truncate font-mono text-xs text-ink-500">{unsetHint}</span>}
						</button>
						{groups.length === 0 && <div className="px-3.5 py-3 text-sm text-ink-500">{t("none")}</div>}
						{groups.map(([provider, list]) => (
							<div key={provider}>
								<div className="px-3.5 pt-2 pb-1 font-mono text-[11px] tracking-wide text-ink-500 uppercase">{groupName(provider)}</div>
								{list.map((m) => {
									const current = value && keyOf(value) === keyOf(m);
									return (
										<button key={keyOf(m)} type="button" onClick={() => pick({ provider: m.provider, id: m.id })} className={clsx("flex w-full items-center gap-2 px-3.5 py-1.5 text-left text-sm hover:bg-ink-800", current && "bg-ink-800")}>
											<span className="w-3.5">{current && <Check className="size-3.5 text-ember-300" />}</span>
											<span className="truncate">{m.name}</span>
											{m.name !== m.id && <span className="ml-auto truncate font-mono text-xs text-ink-500">{m.id}</span>}
										</button>
									);
								})}
							</div>
						))}
					</div>
					{footer && <div className="border-t hairline px-3.5 py-2 text-xs text-ink-500">{footer}</div>}
				</div>
			)}
		</div>
	);
}

function setPlace(surface: DefaultModelSurface, model: ModelRef | undefined): void {
	void updateHostSettings({ defaultModels: { [surface]: model ?? null } });
}

export function DefaultModelsSettings() {
	const t = useT(M);
	const host = useStore((s) => s.hostSettings);
	const models = useStore((s) => s.models);
	const chosen = host?.defaultModels ?? {};
	const global = chosen.global;
	const globalName = global ? (models.find((m) => m.provider === global.provider && m.id === global.id)?.id ?? global.id) : undefined;
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<PageHeader title={t("title")} subtitle={t("subtitle")} />
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="max-w-3xl space-y-8 p-4 md:p-8">
					<Section title={t("globalSection")}>
						<Row label={t("globalRow")} hint={t("globalHint")}>
							<ModelChoice value={global} onChange={(m) => setPlace("global", m)} unsetLabel={t("unset")} unsetRow={t("unsetOption")} />
						</Row>
						<DefaultThinkingRow />
					</Section>
					<Section title={t("placesSection")}>
						{PLACES.map((place) => (
							<Row key={place} label={t(place)} hint={t(`${place}Hint`)}>
								<div className="flex items-center gap-3">
									<ModelChoice value={chosen[place]} onChange={(m) => setPlace(place, m)} unsetLabel={t("follow")} unsetHint={globalName} footer={t("scope", { place: t(place) })} />
									{chosen[place] && (
										<button type="button" className="text-xs text-sky-400 hover:underline" onClick={() => setPlace(place, undefined)}>
											{t("restore")}
										</button>
									)}
								</div>
							</Row>
						))}
					</Section>
					<p className="text-xs text-ink-500">{t("order")}</p>
				</div>
			</div>
		</div>
	);
}
