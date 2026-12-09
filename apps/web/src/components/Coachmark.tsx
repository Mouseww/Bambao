import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { type HintId, markHintSeen, useHintVisible } from "../lib/hints.ts";
import { defineMessages, useT } from "../lib/i18n.ts";

const M = defineMessages({
	zh: {
		settings: "在这里配置模型网关、语音输入、宠物等。第一次用，建议先看看「网关」",
		voice: "点麦克风说话，再点一次结束。默认用浏览器自带的识别（免费）；不好用就到 设置 → 语音 换成网关",
		gotIt: "知道了",
	},
	en: {
		settings: "Set up model gateways, voice input, the pet and more here. If you're new, start with Gateways",
		voice: "Click the microphone to talk, click again to finish. It uses the browser's built-in recogniser (free); if it doesn't work, switch to a gateway in Settings → Voice",
		gotIt: "Got it",
	},
});

const WIDTH = 256;
const GAP = 10;

/**
 * A one-time bubble above the element marked `data-hint="<id>"`. It is portalled to the body so no clipping parent
 * (the sidebar) cuts it off, and it adds nothing to the target's layout. Dismissed by the button or by clicking the target.
 */
export function Coachmark({ id }: { id: HintId }) {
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
		return () => {
			observer.disconnect();
			el.removeEventListener("click", done);
			window.removeEventListener("resize", update);
		};
	}, [visible, id]);

	if (!visible || !rect || rect.width === 0) return null;
	const left = Math.max(8, Math.min(rect.right - WIDTH, window.innerWidth - WIDTH - 8));
	const arrow = Math.max(12, Math.min(rect.left + rect.width / 2 - left - 4, WIDTH - 20));
	return createPortal(
		<div role="status" style={{ position: "fixed", left, bottom: window.innerHeight - rect.top + GAP, width: WIDTH }} className="z-50 rounded-xl border hairline bg-ink-900 p-3 text-xs leading-relaxed text-ink-200 shadow-lg">
			<p>{t(id)}</p>
			<button type="button" onClick={() => markHintSeen(id)} className="mt-2 rounded-md bg-ember-500/15 px-2 py-1 font-medium text-ember-300 hover:bg-ember-500/25">
				{t("gotIt")}
			</button>
			<span style={{ left: arrow }} className="absolute -bottom-1 size-2 rotate-45 border-r border-b hairline bg-ink-900" />
		</div>,
		document.body,
	);
}
