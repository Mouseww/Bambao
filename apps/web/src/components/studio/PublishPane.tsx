import { LoaderCircle, Send } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useT, defineMessages } from "../../lib/i18n.ts";
import { confirmDialog } from "../../lib/dialogs.ts";
import { onPluginChange, toast } from "../../lib/store.ts";
import { Badge, Button, Empty, Field, Input, Textarea } from "../ui.tsx";
import { type StudioJob, studio } from "./api.ts";
import { PaneLayout, SidePanel } from "./layout.tsx";
import { type ChapterMeta, novelApi } from "./novelApi.ts";
import type { PaneProps } from "./sections.tsx";

const P = defineMessages({
	zh: {
		title: "发布",
		chapter: "章节",
		cover: "公众号封面图",
		coverHint: "作品文件夹里的图片路径，例如 video/frames/xxx.png",
		digest: "摘要（可选）",
		wechat: "存为公众号草稿",
		wechatNote: "只建草稿，不会群发；到公众号后台检查后自己发送",
		fanqie: "填进番茄后台",
		fanqieDraft: "存为番茄草稿",
		login: "扫码登录番茄",
		loginHint: "用番茄作家助手 App 扫码。登录状态留在内置浏览器里，不保存账号密码",
		loginWaiting: "等待扫码…",
		loginDone: "已登录",
		loginFail: "等了两分钟没有登录，请重试",
		url: "新建章节页面地址",
		urlHint: "在番茄作家后台打开该书的「新建章节」页，复制地址栏，例如 https://fanqienovel.com/main/writer/…/publish/",
		fanqieNote: "用内置浏览器打开作家后台，填好章节后停下，由你点发布。需要先在浏览器里登录",
		resend: "这一章已发过，再发一次？",
		records: "发布记录",
		noRecords: "还没有发布记录",
		ok: "成功",
		failed: "失败",
		draft: "草稿",
		fill: "填稿",
		wechatSet: "公众号",
		appId: "AppID",
		appSecret: "AppSecret",
		secretKept: "已保存，留空则不改",
		author: "作者名（8 字内）",
		ipNote: "公众号接口要求把本机的出口 IP 加进后台白名单",
		fanqieSet: "番茄小说",
		book: "作品名（和后台一致）",
		fanqieWarn: "番茄没有公开接口，靠浏览器自动化，可能违反平台条款或随改版失效。不保存账号密码",
		save: "保存",
		saved: "已保存",
		started: "已开始：{t}",
		noChapters: "没有已写的章节",
	},
	en: {
		title: "Publish",
		chapter: "Chapter",
		cover: "WeChat cover image",
		coverHint: "Path of an image in the work folder, e.g. video/frames/xxx.png",
		digest: "Summary (optional)",
		wechat: "Save as WeChat draft",
		wechatNote: "Creates a draft only and never sends it out; review and send it in the account backend",
		fanqie: "Fill into Fanqie",
		fanqieDraft: "Save as Fanqie draft",
		login: "Sign in to Fanqie by QR",
		loginHint: "Scan with the Fanqie writer app. The login stays in the built-in browser; no password is stored",
		loginWaiting: "Waiting for the scan…",
		loginDone: "Signed in",
		loginFail: "Not signed in after two minutes; try again",
		url: "New-chapter page address",
		urlHint: "Open the book's New chapter page in the Fanqie writer backend and copy the address, e.g. https://fanqienovel.com/main/writer/…/publish/",
		fanqieNote: "Opens the writer backend in the built-in browser, fills the chapter and stops; you press publish. Sign in there first",
		resend: "This chapter was sent before. Send again?",
		records: "History",
		noRecords: "Nothing published yet",
		ok: "OK",
		failed: "Failed",
		draft: "Draft",
		fill: "Fill",
		wechatSet: "WeChat Official Account",
		appId: "AppID",
		appSecret: "AppSecret",
		secretKept: "Saved; leave empty to keep",
		author: "Author name (8 chars)",
		ipNote: "The WeChat API needs this machine's outgoing IP on the account's allow list",
		fanqieSet: "Fanqie Novel",
		book: "Book title (as in the backend)",
		fanqieWarn: "Fanqie has no public API; this uses browser automation, may break its terms and can stop working when the site changes. No password is stored",
		save: "Save",
		saved: "Saved",
		started: "Started: {t}",
		noChapters: "No written chapters",
	},
});

interface Rec {
	id: string;
	platform: string;
	chapter?: number;
	title: string;
	mode: "draft" | "fill";
	result: "ok" | "failed";
	detail?: string;
	at: number;
}
interface Settings {
	wechat?: { appId: string; appSecretMasked: string; author: string };
	fanqie: { url: string };
}
const small = "px-2.5 py-0.5 text-xs";

export function PublishPane({ workspace, work, jobs }: PaneProps) {
	const t = useT(P);
	const w = work.name;
	const [chapters, setChapters] = useState<ChapterMeta[]>([]);
	const [chapter, setChapter] = useState("");
	const [cover, setCover] = useState("");
	const [digest, setDigest] = useState("");
	const [records, setRecords] = useState<Rec[]>([]);
	const [settings, setSettings] = useState<Settings | undefined>();
	const [appId, setAppId] = useState("");
	const [secret, setSecret] = useState("");
	const [author, setAuthor] = useState("");
	const [url, setUrl] = useState("");
	const [qr, setQr] = useState<{ tab: string; src: string } | undefined>();
	const busy = jobs.some((j) => j.work === w && j.kind.startsWith("publish.") && (j.status === "running" || j.status === "queued"));

	const reload = useCallback(() => {
		void studio<{ records: Rec[] }>(workspace, "publish.records", { work: w }).then((r) => r && setRecords(r.records));
	}, [workspace, w]);
	useEffect(() => {
		reload();
		return onPluginChange("studio", reload);
	}, [reload, busy]);
	useEffect(() => {
		void novelApi.get(workspace, w).then((r) => {
			if (!r) return;
			const written = r.chapters.filter((c) => c.words > 0);
			setChapters(written);
			setChapter((c) => c || (written.at(-1) ? String(written.at(-1)!.number) : ""));
		});
		void studio<Settings>(workspace, "publish.settings", {}).then((s) => {
			if (!s) return;
			setSettings(s);
			setAppId(s.wechat?.appId ?? "");
			setAuthor(s.wechat?.author ?? "");
			setUrl(s.fanqie.url);
		});
	}, [workspace, w]);

	const send = async (kind: "publish.wechat" | "publish.fanqie", draft = false) => {
		const n = Number(chapter);
		if (!n) return toast(t("noChapters"));
		let r = await studio<{ job?: StudioJob; already?: Rec }>(workspace, "publish.run", { work: w, kind, chapter: n, cover, digest, draft });
		if (r?.already) {
			if (!(await confirmDialog(t("resend")))) return;
			r = await studio<{ job?: StudioJob }>(workspace, "publish.run", { work: w, kind, chapter: n, cover, digest, draft, again: true });
		}
		if (r?.job) toast(t("started", { t: r.job.title }));
	};
	useEffect(() => {
		if (!qr) return;
		let dead = false;
		const end = Date.now() + 120_000;
		const tick = async () => {
			if (dead) return;
			const r = await studio<{ loggedIn: boolean }>(workspace, "publish.fanqie.loginStatus", { tab: qr.tab });
			if (dead) return;
			if (r?.loggedIn) {
				setQr(undefined);
				return toast(t("loginDone"));
			}
			if (!r || Date.now() > end) {
				setQr(undefined);
				return toast(t("loginFail"), "error");
			}
			setTimeout(() => void tick(), 2000);
		};
		const id = setTimeout(() => void tick(), 2000);
		return () => {
			dead = true;
			clearTimeout(id);
		};
	}, [qr, workspace, t]);
	const login = async () => {
		const r = await studio<{ tab: string; qr: string }>(workspace, "publish.fanqie.login", {});
		if (r) setQr({ tab: r.tab, src: r.qr });
	};
	const saveSettings = async () => {
		const s = await studio<Settings>(workspace, "publish.settings.save", { wechat: { appId, appSecret: secret, author }, fanqie: { url } });
		if (s) {
			setSettings(s);
			setSecret("");
			toast(t("saved"));
		}
	};

	const side = (
		<>
			<SidePanel title={t("wechatSet")}>
				<div className="space-y-3">
					<p className="text-xs text-ink-500">{t("ipNote")}</p>
					<Field label={t("appId")}>
						<Input value={appId} onChange={(e) => setAppId(e.target.value)} />
					</Field>
					<Field label={t("appSecret")}>
						<Input type="password" autoComplete="off" value={secret} placeholder={settings?.wechat ? `${settings.wechat.appSecretMasked} · ${t("secretKept")}` : ""} onChange={(e) => setSecret(e.target.value)} />
					</Field>
					<Field label={t("author")}>
						<Input value={author} maxLength={8} onChange={(e) => setAuthor(e.target.value)} />
					</Field>
					<Button variant="outline" className={small} onClick={() => void saveSettings()}>
						{t("save")}
					</Button>
				</div>
			</SidePanel>
			<SidePanel title={t("fanqieSet")}>
				<div className="space-y-3">
					<p className="text-xs text-ink-500">{t("fanqieWarn")}</p>
					<Field label={t("url")} hint={t("urlHint")}>
						<Input value={url} onChange={(e) => setUrl(e.target.value)} />
					</Field>
					<Button variant="outline" className={small} onClick={() => void login()}>
						{t("login")}
					</Button>
					<p className="text-xs text-ink-500">{t("loginHint")}</p>
					{qr && (
						<div className="space-y-1.5">
							<img src={qr.src} alt="" className="size-40 rounded-lg bg-white p-1" />
							<p className="text-xs text-ink-500">{t("loginWaiting")}</p>
						</div>
					)}
					<Button variant="outline" className={small} onClick={() => void saveSettings()}>
						{t("save")}
					</Button>
				</div>
			</SidePanel>
		</>
	);

	return (
		<PaneLayout title={t("title")} side={side}>
			<div className="space-y-5 p-4 max-md:p-3">
				<div className="space-y-3 rounded-xl border hairline p-3">
					<Field label={t("chapter")}>
						<select value={chapter} onChange={(e) => setChapter(e.target.value)} className="w-full rounded-lg border hairline bg-transparent px-3 py-2 text-sm text-ink-100">
							{chapters.map((c) => (
								<option key={c.number} value={c.number}>
									{c.title ? `${c.number} · ${c.title}` : c.number}
								</option>
							))}
						</select>
					</Field>
					<Field label={t("cover")} hint={t("coverHint")}>
						<Input value={cover} onChange={(e) => setCover(e.target.value)} />
					</Field>
					<Field label={t("digest")}>
						<Textarea rows={2} value={digest} onChange={(e) => setDigest(e.target.value)} />
					</Field>
					<div className="grid gap-3 md:grid-cols-2">
						<div className="space-y-1.5">
							<Button variant="accent" disabled={busy || !chapter || !cover} onClick={() => void send("publish.wechat")}>
								{busy ? <LoaderCircle className="size-4 animate-spin" /> : <Send className="size-4" />}
								{t("wechat")}
							</Button>
							<p className="text-xs text-ink-500">{t("wechatNote")}</p>
						</div>
						<div className="space-y-1.5">
							<div className="flex flex-wrap gap-2">
								<Button variant="outline" disabled={busy || !chapter} onClick={() => void send("publish.fanqie")}>
									{t("fanqie")}
								</Button>
								<Button variant="outline" disabled={busy || !chapter} onClick={() => void send("publish.fanqie", true)}>
									{t("fanqieDraft")}
								</Button>
							</div>
							<p className="text-xs text-ink-500">{t("fanqieNote")}</p>
						</div>
					</div>
				</div>
				<div>
					<p className="mb-2 text-xs font-semibold text-ink-500">{t("records")}</p>
					{records.length ? (
						<div className="space-y-1.5">
							{records.map((r) => (
								<div key={r.id} className="flex items-start gap-2 rounded-lg border hairline px-3 py-2 text-sm">
									<Badge tone={r.result === "ok" ? "moss" : "rose"}>{r.result === "ok" ? t("ok") : t("failed")}</Badge>
									<div className="min-w-0 flex-1">
										<p className="truncate text-ink-100">
											{r.platform === "wechat-mp" ? t("wechatSet") : t("fanqieSet")} · {r.mode === "draft" ? t("draft") : t("fill")} · {r.title}
										</p>
										{r.detail && <p className="truncate text-xs text-ink-500">{r.detail}</p>}
									</div>
									<span className="shrink-0 text-xs text-ink-500">{new Date(r.at).toLocaleString()}</span>
								</div>
							))}
						</div>
					) : (
						<Empty icon={<Send className="size-5" />} title={t("noRecords")} />
					)}
				</div>
			</div>
		</PaneLayout>
	);
}
