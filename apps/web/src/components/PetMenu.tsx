import clsx from "clsx";
import { AppWindow, BellOff, Bell, EyeOff, Gauge, MessageCircle, Settings, Timer, TimerOff } from "lucide-react";
import { useEffect, useRef } from "react";
import { defineMessages, useT } from "../lib/i18n.ts";
import type { PetLive } from "../lib/petLive.ts";

const M = defineMessages({
	zh: { ask: "对她说句话", dnd: "勿扰（让她睡）", wake: "叫醒她", focus: "专注 25 分钟", focus50: "专注 50 分钟", stop: "停止专注", patrol: "检查一下这台电脑", main: "打开主窗口", settings: "八宝设置", hide: "隐藏八宝", size: "大小", s: "小", m: "中", l: "大" },
	en: { ask: "Talk to her", dnd: "Do not disturb", wake: "Wake her", focus: "Focus 25 min", focus50: "Focus 50 min", stop: "Stop focus", patrol: "Check this computer", main: "Open main window", settings: "Pet settings", hide: "Hide her", size: "Size", s: "S", m: "M", l: "L" },
});

interface Props {
	live: PetLive | null;
	dnd: boolean;
	sizeIdx: number;
	onClose: () => void;
	onAsk: () => void;
	onDnd: () => void;
	onSize: (i: number) => void;
	onFocus: (minutes: number) => void;
	onPatrol: () => void;
	onOpenMain: () => void;
	onSettings: () => void;
	onHide: () => void;
}

/** Right-click menu, drawn like the app's context menu and shown in the card stack above her. */
export function PetMenu({ live, dnd, sizeIdx, onClose, onAsk, onDnd, onSize, onFocus, onPatrol, onOpenMain, onSettings, onHide }: Props) {
	const t = useT(M);
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
		const away = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
		window.addEventListener("keydown", key);
		window.addEventListener("blur", onClose);
		// a press on her (not on the menu) closes it too; the right-click that opened it is not a pointerdown
		window.addEventListener("pointerdown", away);
		return () => {
			window.removeEventListener("keydown", key);
			window.removeEventListener("blur", onClose);
			window.removeEventListener("pointerdown", away);
		};
	}, [onClose]);

	const run = (fn: () => void, keep = false) => () => {
		fn();
		if (!keep) onClose();
	};
	const Item = ({ icon: Icon, label, on, keep }: { icon: typeof Bell; label: string; on: () => void; keep?: boolean }) => (
		<button type="button" role="menuitem" onClick={run(on, keep)} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm text-ink-200 transition-colors hover:bg-[rgb(var(--hair)/0.08)] hover:text-ink-100">
			<Icon className="size-4 shrink-0 text-ink-400" />
			<span className="min-w-0 flex-1 truncate">{label}</span>
		</button>
	);
	return (
		<div ref={ref} role="menu" className="animate-rise rounded-xl border border-ink-700 bg-pop p-1 text-sm sheen" onContextMenu={(e) => e.preventDefault()}>
			<Item icon={MessageCircle} label={t("ask")} on={onAsk} />
			<Item icon={dnd ? Bell : BellOff} label={dnd ? t("wake") : t("dnd")} on={onDnd} />
			{live?.focus ? (
				<Item icon={TimerOff} label={t("stop")} on={() => onFocus(0)} />
			) : (
				<>
					<Item icon={Timer} label={t("focus")} on={() => onFocus(25)} />
					<Item icon={Timer} label={t("focus50")} on={() => onFocus(50)} />
				</>
			)}
			{live?.jarvis && <Item icon={Gauge} label={t("patrol")} on={onPatrol} />}
			<div className="my-1 h-px bg-ink-700/70" />
			<div className="flex items-center gap-2.5 px-2.5 py-1.5 text-ink-300">
				<span className="flex-1">{t("size")}</span>
				{(["s", "m", "l"] as const).map((k, i) => (
					<button key={k} type="button" onClick={() => onSize(i)} className={clsx("rounded-md px-2 py-0.5 text-xs transition-colors", sizeIdx === i ? "bg-[rgb(var(--hair)/0.12)] text-ink-100" : "text-ink-400 hover:text-ink-100")}>
						{t(k)}
					</button>
				))}
			</div>
			<div className="my-1 h-px bg-ink-700/70" />
			<Item icon={AppWindow} label={t("main")} on={onOpenMain} />
			<Item icon={Settings} label={t("settings")} on={onSettings} />
		</div>
	);
}
