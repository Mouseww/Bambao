import type { CenterInvite } from "@bambao/protocol";
import { Check, Copy, UserPlus } from "lucide-react";
import { useEffect, useState } from "react";
import { copyToClipboard } from "../lib/clipboard.ts";
import { loadInvite } from "../lib/center.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { toast } from "../lib/store.ts";
import { Button, Input } from "./ui.tsx";

const M = defineMessages({
	zh: {
		title: "邀请好友，各得积分",
		rule: "好友通过你的链接注册并验证邮箱后，你得 {a} 积分，好友额外得 {b} 积分。",
		cap: "每人最多奖励 {n} 位好友。",
		copy: "复制链接",
		copied: "已复制",
		copyFailed: "复制失败，请手动选中复制",
		code: "邀请码 {c}，好友注册时也可以手动填写。别名邮箱、一次性邮箱注册的账号无法领取奖励。",
		invited: "已邀请",
		earned: "累计获得积分",
		recent: "最近邀请",
		loadFailed: "邀请信息读取失败：{e}",
		empty: "还没有人通过你的链接注册，把链接发给朋友试试。",
	},
	en: {
		title: "Invite friends, both earn points",
		rule: "When a friend signs up through your link and verifies their email, you get {a} points and they get {b} extra.",
		cap: "Rewards are capped at {n} friends per person.",
		copy: "Copy link",
		copied: "Copied",
		copyFailed: "Could not copy, please select and copy it by hand",
		code: "Invite code {c}; friends can also type it in when signing up. Accounts made with alias or disposable emails cannot claim the reward.",
		invited: "Invited",
		earned: "Points earned",
		recent: "Recent invites",
		loadFailed: "Could not load invite info: {e}",
		empty: "No one has signed up through your link yet. Send it to a friend.",
	},
});

/** The site's invite-for-points campaign, shown where signed-in users already look at their points. Hidden when the site has it off. */
export function InviteCard() {
	const t = useT(M);
	const [info, setInfo] = useState<CenterInvite | null>(null);
	const [error, setError] = useState("");
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		let alive = true;
		void loadInvite().then((r) => {
			if (!alive) return;
			if ("info" in r) setInfo(r.info);
			else setError(r.error);
		});
		return () => {
			alive = false;
		};
	}, []);
	if (error) return <p className="rounded-xl border hairline bg-ink-900/60 px-4 py-3 text-xs text-ink-500">{t("loadFailed", { e: error })}</p>;
	if (!info?.enabled) return null;

	const copy = async () => {
		try {
			await copyToClipboard(info.link);
			setCopied(true);
			toast(t("copied"), "info");
			setTimeout(() => setCopied(false), 2000);
		} catch {
			toast(t("copyFailed"), "error");
		}
	};
	const n = (v: number) => v.toLocaleString("en-US");

	return (
		<section className="space-y-4 rounded-xl border border-ember-500/25 bg-ember-500/[0.05] p-5">
			<div className="flex items-start gap-3">
				<span className="grid size-9 shrink-0 place-items-center rounded-lg bg-ember-500/12 text-ember-300">
					<UserPlus className="size-4" />
				</span>
				<div className="min-w-0 flex-1">
					<h2 className="text-sm font-medium text-ink-100">{t("title")}</h2>
					<p className="mt-1 text-sm leading-relaxed text-ink-400">
						{t("rule", { a: n(info.inviterPoints), b: n(info.inviteePoints) })}
						{info.maxPerUser > 0 ? ` ${t("cap", { n: info.maxPerUser })}` : ""}
					</p>
				</div>
			</div>
			<div className="flex items-center gap-2">
				<Input readOnly value={info.link} onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 font-mono text-xs" />
				<Button variant="primary" onClick={() => void copy()}>
					{copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? t("copied") : t("copy")}
				</Button>
			</div>
			<p className="text-xs text-ink-500">{t("code", { c: info.code })}</p>
			<div className="flex gap-6 border-t hairline pt-3 text-sm">
				<div>
					<div className="text-xs text-ink-500">{t("invited")}</div>
					<b className="text-ink-100">{n(info.invited)}</b>
				</div>
				<div>
					<div className="text-xs text-ink-500">{t("earned")}</div>
					<b className="text-ink-100">{n(info.earned)}</b>
				</div>
			</div>
			{info.recent.length > 0 ? (
				<div className="space-y-1">
					<div className="text-xs font-semibold text-ink-300">{t("recent")}</div>
					{info.recent.slice(0, 5).map((r, i) => (
						<div key={`${r.at}-${i}`} className="flex items-center gap-3 text-xs text-ink-400">
							<span className="min-w-0 flex-1 truncate font-mono">{r.who}</span>
							<span className="text-moss-400">+{n(r.points)}</span>
							<span className="text-ink-500">{r.at ? new Date(r.at).toLocaleDateString() : ""}</span>
						</div>
					))}
				</div>
			) : (
				<p className="text-xs text-ink-500">{t("empty")}</p>
			)}
		</section>
	);
}
