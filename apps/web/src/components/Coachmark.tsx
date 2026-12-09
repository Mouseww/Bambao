import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { type HintId, markHintSeen, useHintVisible } from "../lib/hints.ts";
import { defineMessages, useT } from "../lib/i18n.ts";

const M = defineMessages({
	zh: {
		settings: "在这里配置模型网关、语音输入、宠物等。第一次用，建议先看看「网关」",
		voice: "点麦克风说话，再点一次结束。默认用浏览器自带的识别（免费）；不好用就到 设置 → 语音 换成网关",
		tabGateways: "先在「网关」里添加一个模型网关，对话才有模型可用",
		tabVoice: "语音输入的识别引擎在这里选：浏览器自带（免费）或网关",
		gotIt: "知道了",
	},
	en: {
		settings: "Set up model gateways, voice input, the pet and more here. If you're new, start with Gateways",
		voice: "Click the microphone to talk, click again to finish. It uses the browser's built-in recogniser (free); if it doesn't work, switch to a gateway in Settings → Voice",
		tabGateways: "Add a model gateway here first, so chats have a model to use",
		tabVoice: "Pick the voice recognition engine here: the browser's built-in one (free) or a gateway",
		gotIt: "Got it",
	},
});

const WIDTH = 256;
const GAP = 10;

/**
 * A one-time bubble beside the element marked `data-hint="<id>"`: above it by default, to its right with `side="right"`
 * (for the settings sidebar tabs). It is portalled to the body so no clipping parent cuts it off, and it adds nothing
 * to the target's layout. Dismissed by the button or by clicking the target.
 */
export function Coachmark({ id, side = "top" }: { id: HintId; side?: "top" | "right" }) {
	const t = useT(M);
	const visible = useHintVisible(id);
	const [rect, setRect] = useState<DOMRect | null>(null);

	useEffect(() => {
		if (!visible) return;
		const el = document.querySelector<HTMLElement>(`[data-hint="${id}"]`);
		if (!el) return setRect(null);
		const update = () => setRect(el.getBoundingClientRect());
		update();
		const done = () => markHintSeen(id);
		const observer = new ResizeObserver(update);
		observer.observe(el);
		el.addEventListener("click", done);
		window.addEventListener("resize", update);
		window.addEventListener("scroll", update, true);
		return () => {
			observer.disconnect();
			el.removeEventListener("click", done);
			window.removeEventListener("resize", update);
			window.removeEventListener("scroll", update, true);
		};
	}, [visible, id]);

	if (!visible || !rect || rect.width === 0) return null;
	const button = (
		<button type="button" onClick={() => markHintSeen(id)} className="mt-2 rounded-md bg-ember-500/15 px-2 py-1 font-medium text-ember-300 hover:bg-ember-500/25">
			{t("gotIt")}
		</button>
	);
	const box = "z-50 rounded-xl border hairline bg-ink-900 p-3 text-xs leading-relaxed text-ink-200 shadow-lg";

	if (side === "right") {
		// Keep it on screen; the arrow stays on the target's vertical centre.
		const top = Math.max(8, Math.min(rect.top + rect.height / 2 - 24, window.innerHeight - 140));
		const arrow = Math.max(12, Math.min(rect.top + rect.height / 2 - top - 4, 100));
		return createPortal(
			<div role="status" style={{ position: "fixed", left: Math.min(rect.right + GAP, window.innerWidth - WIDTH - 8), top, width: WIDTH }} className={box}>
				<p>{t(id)}</p>
				{button}
				<span style={{ top: arrow }} className="absolute -left-1 size-2 rotate-45 border-b border-l hairline bg-ink-900" />
			</div>,
			document.body,
		);
	}

	const left = Math.max(8, Math.min(rect.right - WIDTH, window.innerWidth - WIDTH - 8));
	const arrow = Math.max(12, Math.min(rect.left + rect.width / 2 - left - 4, WIDTH - 20));
	return createPortal(
		<div role="status" style={{ position: "fixed", left, bottom: window.innerHeight - rect.top + GAP, width: WIDTH }} className={box}>
			<p>{t(id)}</p>
			{button}
			<span style={{ left: arrow }} className="absolute -bottom-1 size-2 rotate-45 border-r border-b hairline bg-ink-900" />
		</div>,
		document.body,
	);
}
