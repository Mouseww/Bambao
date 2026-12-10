import { Clapperboard, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { defineMessages, useT } from "../lib/i18n.ts";
import { pluginCall, toast } from "../lib/store.ts";
import { Badge, Button, Dialog, Field, Input, Select } from "./ui.tsx";

type Protocol = "openai-images" | "openai-videos" | "gemini" | "fal";
type Auth = { type: "native" } | { type: "bearer" } | { type: "header"; header: string; prefix?: string } | { type: "none" };
interface Model {
	id: string;
	name?: string;
	kind: "image" | "video";
	caps: Record<string, unknown>;
	price?: { unit: "image" | "second"; amount: number; currency: string };
}
interface Provider {
	id: string;
	name: string;
	protocol: Protocol;
	baseUrl: string;
	auth: Auth;
	apiKey?: string;
	headers?: Record<string, string>;
	models: Model[];
	enabled?: boolean;
	readOnly?: boolean;
}
interface Settings {
	defaultImage?: string;
	defaultVideo?: string;
	dailyLimit: number;
	dailyCountLimit: number;
	confirmVideo: boolean;
	noAsk: string[];
}
type Defaults = Record<Protocol, { baseUrl: string; models: { id: string; kind: "image" | "video" }[] }>;

const PROTOCOLS: Protocol[] = ["openai-images", "openai-videos", "gemini", "fal"];

const M = defineMessages({
	zh: {
		title: "图片与视频",
		hint: "给 Agent 和创作工作台用的生图、生视频网关。用自己的网关时 Bambao 不收费。",
		add: "添加",
		empty: "还没有配置。添加一个提供方后，Agent 才能生成图片和视频。",
		models: "{n} 个模型",
		test: "测试连接",
		edit: "编辑提供方",
		newTitle: "添加提供方",
		name: "名称",
		id: "标识",
		idHint: "字母、数字、- 和 _，保存后不能改",
		protocol: "协议",
		baseUrl: "地址",
		auth: "鉴权方式",
		authNative: "按协议默认",
		authBearer: "Bearer",
		authNone: "不鉴权",
		key: "密钥",
		keyHint: "只保存在本机，不会回传明文",
		modelsLabel: "模型",
		modelId: "模型 id",
		image: "图片",
		video: "视频",
		price: "单价",
		perImage: "每张",
		perSecond: "每秒",
		addModel: "添加模型",
		save: "保存",
		cancel: "取消",
		remove: "删除",
		saved: "已保存",
		removeConfirm: "删除这个提供方？",
		settings: "默认与限额",
		defImage: "默认图片模型",
		defVideo: "默认视频模型",
		none: "未设置",
		dailyLimit: "每日费用上限",
		dailyCount: "每日调用次数上限",
		limitHint: "0 表示不限制",
		confirmVideo: "生成视频前确认",
		on: "开",
		off: "关",
		used: "今天已用 {spent}，{count} 次",
		noAsk: "已设为不再询问：{n} 个模型",
	},
	en: {
		title: "Images & video",
		hint: "Image and video gateways for the agent and the creation studio. Bambao does not charge when you use your own gateway.",
		add: "Add",
		empty: "Nothing set up yet. Add a provider so the agent can make images and videos.",
		models: "{n} models",
		test: "Test connection",
		edit: "Edit provider",
		newTitle: "Add provider",
		name: "Name",
		id: "ID",
		idHint: "Letters, digits, - and _; cannot change after saving",
		protocol: "Protocol",
		baseUrl: "Base URL",
		auth: "Auth",
		authNative: "Protocol default",
		authBearer: "Bearer",
		authNone: "None",
		key: "API key",
		keyHint: "Stored on this machine only; never sent back in clear",
		modelsLabel: "Models",
		modelId: "Model id",
		image: "Image",
		video: "Video",
		price: "Price",
		perImage: "per image",
		perSecond: "per second",
		addModel: "Add model",
		save: "Save",
		cancel: "Cancel",
		remove: "Delete",
		saved: "Saved",
		removeConfirm: "Delete this provider?",
		settings: "Defaults and limits",
		defImage: "Default image model",
		defVideo: "Default video model",
		none: "Not set",
		dailyLimit: "Daily spending limit",
		dailyCount: "Daily call limit",
		limitHint: "0 means no limit",
		confirmVideo: "Ask before making a video",
		on: "On",
		off: "Off",
		used: "Today: {spent} spent, {count} calls",
		noAsk: "Set to never ask: {n} models",
	},
});

const idFrom = (name: string) =>
	name
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40) || "provider";

/** The "Images & video" part of Settings > AI gateways, backed by the media plugin. */
export function MediaGateways() {
	const t = useT(M);
	const [providers, setProviders] = useState<Provider[]>([]);
	const [defaults, setDefaults] = useState<Defaults | null>(null);
	const [settings, setSettings] = useState<Settings | null>(null);
	const [usage, setUsage] = useState({ count: 0, spent: 0 });
	const [editing, setEditing] = useState<{ provider: Provider; isNew: boolean } | null>(null);

	const load = useCallback(async () => {
		const [p, s] = await Promise.all([pluginCall<{ providers: Provider[]; defaults: Defaults }>("media", "providers.list"), pluginCall<{ settings: Settings; usage: { count: number; spent: number } }>("media", "settings.get")]);
		if (p) {
			setProviders(p.providers);
			setDefaults(p.defaults);
		}
		if (s) {
			setSettings(s.settings);
			setUsage(s.usage);
		}
	}, []);
	useEffect(() => void load(), [load]);

	const options = (kind: "image" | "video") => providers.filter((p) => p.enabled !== false).flatMap((p) => p.models.filter((m) => m.kind === kind).map((m) => ({ value: `${p.id}/${m.id}`, label: `${p.name} · ${m.name || m.id}` })));
	const save = async (patch: Partial<Settings>) => {
		const r = await pluginCall<{ settings: Settings }>("media", "settings.save", { settings: patch });
		if (r) setSettings(r.settings);
	};
	const test = async (p: Provider) => {
		const r = await pluginCall<{ ok: boolean; message: string }>("media", "providers.test", { id: p.id });
		if (r) toast(r.message, r.ok ? "info" : "error");
	};

	return (
		<section className="mt-8">
			<div className="mb-3 flex items-end gap-3">
				<div className="min-w-0 flex-1">
					<h2 className="font-display text-lg font-semibold">{t("title")}</h2>
					<p className="mt-0.5 text-xs text-ink-500">{t("hint")}</p>
				</div>
				<Button
					variant="outline"
					disabled={!defaults}
					onClick={() => defaults && setEditing({ isNew: true, provider: { id: "", name: "", protocol: "openai-images", baseUrl: defaults["openai-images"].baseUrl, auth: { type: "native" }, models: defaults["openai-images"].models.map((m) => ({ ...m, caps: {} })) } })}
				>
					<Plus className="size-4" /> {t("add")}
				</Button>
			</div>
			{providers.length === 0 ? (
				<div className="rounded-xl border hairline p-6 text-center text-sm text-ink-400">
					<Clapperboard className="mx-auto mb-2 size-5 text-ink-500" />
					{t("empty")}
				</div>
			) : (
				<div className="grid gap-3 @3xl:grid-cols-2">
					{providers.map((p) => (
						<div key={p.id} className="rounded-xl border hairline bg-ink-900/60 p-4">
							<button type="button" onClick={() => !p.readOnly && setEditing({ provider: structuredClone(p), isNew: false })} className="block w-full text-left">
								<div className="flex items-center gap-2">
									<span className={p.enabled === false ? "size-2 rounded-full bg-ink-600" : "size-2 rounded-full bg-moss-400"} />
									<span className="font-display font-semibold">{p.name}</span>
									<span className="ml-auto font-mono text-xs text-ink-500">{p.id}</span>
								</div>
								<div className="mt-1 truncate font-mono text-xs text-ink-500">{p.baseUrl}</div>
								<div className="mt-3 flex flex-wrap gap-1.5">
									<Badge tone="ember">{p.protocol}</Badge>
									<Badge tone="sky">{t("models", { n: p.models.length })}</Badge>
								</div>
							</button>
							<Button variant="ghost" className="mt-2 px-2.5 py-0.5 text-xs" onClick={() => void test(p)}>
								{t("test")}
							</Button>
						</div>
					))}
				</div>
			)}
			{settings && (
				<div className="mt-4 rounded-xl border hairline p-4">
					<h3 className="mb-3 text-sm font-semibold text-ink-200">{t("settings")}</h3>
					<div className="grid gap-3 @3xl:grid-cols-2">
						<Field label={t("defImage")}>
							<Select value={settings.defaultImage ?? ""} onChange={(e) => void save({ defaultImage: e.target.value })}>
								<option value="">{t("none")}</option>
								{options("image").map((o) => (
									<option key={o.value} value={o.value}>
										{o.label}
									</option>
								))}
							</Select>
						</Field>
						<Field label={t("defVideo")}>
							<Select value={settings.defaultVideo ?? ""} onChange={(e) => void save({ defaultVideo: e.target.value })}>
								<option value="">{t("none")}</option>
								{options("video").map((o) => (
									<option key={o.value} value={o.value}>
										{o.label}
									</option>
								))}
							</Select>
						</Field>
						<Field label={t("dailyLimit")} hint={t("limitHint")}>
							<Input type="number" min={0} defaultValue={settings.dailyLimit} onBlur={(e) => void save({ dailyLimit: Math.max(0, Number(e.target.value) || 0) })} />
						</Field>
						<Field label={t("dailyCount")} hint={t("limitHint")}>
							<Input type="number" min={0} defaultValue={settings.dailyCountLimit} onBlur={(e) => void save({ dailyCountLimit: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
						</Field>
						<Field label={t("confirmVideo")}>
							<Select value={settings.confirmVideo ? "1" : "0"} onChange={(e) => void save({ confirmVideo: e.target.value === "1" })}>
								<option value="1">{t("on")}</option>
								<option value="0">{t("off")}</option>
							</Select>
						</Field>
					</div>
					<p className="mt-3 text-xs text-ink-500">
						{t("used", { spent: usage.spent, count: usage.count })}
						{settings.noAsk.length > 0 && ` · ${t("noAsk", { n: settings.noAsk.length })}`}
					</p>
				</div>
			)}
			{editing && defaults && (
				<ProviderEditor
					key={editing.isNew ? "new" : editing.provider.id}
					initial={editing.provider}
					isNew={editing.isNew}
					defaults={defaults}
					onClose={() => setEditing(null)}
					onDone={async () => {
						setEditing(null);
						await load();
					}}
				/>
			)}
		</section>
	);
}

function ProviderEditor({ initial, isNew, defaults, onClose, onDone }: { initial: Provider; isNew: boolean; defaults: Defaults; onClose: () => void; onDone: () => Promise<void> }) {
	const t = useT(M);
	const [p, setP] = useState<Provider>(initial);
	const [busy, setBusy] = useState(false);
	const set = (patch: Partial<Provider>) => setP((cur) => ({ ...cur, ...patch }));
	const setModel = (i: number, patch: Partial<Model>) => set({ models: p.models.map((m, j) => (j === i ? { ...m, ...patch } : m)) });
	const changeProtocol = (protocol: Protocol) => {
		const d = defaults[protocol];
		// A fresh provider follows the protocol's usual address and models; an existing one keeps what the user typed.
		set(isNew ? { protocol, baseUrl: d.baseUrl, models: d.models.map((m) => ({ ...m, caps: {} })) } : { protocol });
	};
	const id = isNew ? idFrom(p.name) : p.id;
	const valid = p.name.trim() && /^https?:\/\//i.test(p.baseUrl) && p.models.length > 0 && p.models.every((m) => m.id.trim());

	return (
		<Dialog title={isNew ? t("newTitle") : t("edit")} onClose={onClose}>
			<div className="max-h-[70vh] space-y-3 overflow-y-auto pr-1">
				<Field label={t("name")}>
					<Input autoFocus value={p.name} onChange={(e) => set({ name: e.target.value })} />
				</Field>
				<Field label={t("id")} hint={isNew ? t("idHint") : undefined}>
					<Input value={id} disabled readOnly />
				</Field>
				<Field label={t("protocol")}>
					<Select value={p.protocol} onChange={(e) => changeProtocol(e.target.value as Protocol)}>
						{PROTOCOLS.map((x) => (
							<option key={x} value={x}>
								{x}
							</option>
						))}
					</Select>
				</Field>
				<Field label={t("baseUrl")}>
					<Input value={p.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })} spellCheck={false} />
				</Field>
				<div className="grid grid-cols-2 gap-3">
					<Field label={t("auth")}>
						<Select value={p.auth.type === "header" ? "native" : p.auth.type} onChange={(e) => set({ auth: { type: e.target.value as "native" | "bearer" | "none" } })}>
							<option value="native">{t("authNative")}</option>
							<option value="bearer">{t("authBearer")}</option>
							<option value="none">{t("authNone")}</option>
						</Select>
					</Field>
					<Field label={t("key")} hint={t("keyHint")}>
						<Input type="password" value={p.apiKey ?? ""} onChange={(e) => set({ apiKey: e.target.value })} autoComplete="off" />
					</Field>
				</div>
				<div>
					<span className="mb-1.5 block text-xs font-semibold text-ink-300">{t("modelsLabel")}</span>
					<div className="space-y-2">
						{p.models.map((m, i) => (
							<div key={i} className="grid grid-cols-[1fr_5.5rem_5rem_6rem_auto] items-center gap-2 max-md:grid-cols-2">
								<Input aria-label={t("modelId")} placeholder={t("modelId")} value={m.id} onChange={(e) => setModel(i, { id: e.target.value })} spellCheck={false} />
								<Select aria-label={t("modelsLabel")} value={m.kind} onChange={(e) => setModel(i, { kind: e.target.value as "image" | "video", price: m.price && { ...m.price, unit: e.target.value === "image" ? "image" : "second" } })}>
									<option value="image">{t("image")}</option>
									<option value="video">{t("video")}</option>
								</Select>
								<Input
									aria-label={t("price")}
									type="number"
									min={0}
									step="0.01"
									placeholder={m.kind === "image" ? t("perImage") : t("perSecond")}
									value={m.price?.amount ?? ""}
									onChange={(e) => setModel(i, { price: e.target.value === "" ? undefined : { unit: m.kind === "image" ? "image" : "second", amount: Math.max(0, Number(e.target.value) || 0), currency: m.price?.currency ?? "CNY" } })}
								/>
								<Input aria-label="currency" placeholder="CNY" value={m.price?.currency ?? ""} disabled={!m.price} onChange={(e) => m.price && setModel(i, { price: { ...m.price, currency: e.target.value.toUpperCase().slice(0, 4) } })} />
								<Button variant="danger" aria-label={t("remove")} onClick={() => set({ models: p.models.filter((_, j) => j !== i) })}>
									<Trash2 className="size-4" />
								</Button>
							</div>
						))}
					</div>
					<Button variant="ghost" className="mt-2" onClick={() => set({ models: [...p.models, { id: "", kind: "image", caps: {} }] })}>
						<Plus className="size-4" /> {t("addModel")}
					</Button>
				</div>
			</div>
			<div className="mt-4 flex items-center justify-end gap-2">
				{!isNew && (
					<Button
						variant="danger"
						className="mr-auto"
						onClick={async () => {
							const { confirmDialog } = await import("../lib/dialogs.ts");
							if (!(await confirmDialog(t("removeConfirm"), { danger: true }))) return;
							if (await pluginCall("media", "providers.delete", { id: p.id })) await onDone();
						}}
					>
						{t("remove")}
					</Button>
				)}
				<Button variant="ghost" onClick={onClose}>
					{t("cancel")}
				</Button>
				<Button
					variant="accent"
					disabled={!valid || busy}
					onClick={async () => {
						setBusy(true);
						try {
							const r = await pluginCall("media", "providers.save", { provider: { ...p, id, models: p.models.map((m) => ({ ...m, id: m.id.trim() })) } });
							if (r) {
								toast(t("saved"));
								await onDone();
							}
						} finally {
							setBusy(false);
						}
					}}
				>
					{t("save")}
				</Button>
			</div>
		</Dialog>
	);
}
