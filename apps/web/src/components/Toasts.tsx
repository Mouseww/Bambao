import clsx from "clsx";
import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import { defineMessages, useT } from "../lib/i18n.ts";
import { dismissToast, useStore } from "../lib/store.ts";

const M = defineMessages({ zh: { close: "关闭提示" }, en: { close: "Dismiss notification" } });

export function Toasts() {
	const close = useT(M)("close");
	const toasts = useStore((s) => s.toasts);
	return (
		<div className="pointer-events-none fixed right-3 bottom-3 left-3 z-50 flex flex-col gap-2 md:right-5 md:bottom-5 md:left-auto md:w-80" aria-live="polite">
			{toasts.map((t) => (
				<div
					key={t.id}
					className={clsx(
						"sheen pointer-events-auto flex animate-pop items-start gap-2.5 rounded-xl border bg-pop px-3.5 py-3 text-sm",
						t.level === "error" ? "border-rose-400/30" : t.level === "warning" ? "border-ember-500/30" : "border-ink-700",
					)}
				>
					{t.level === "error" ? (
						<AlertTriangle className="icon-shake mt-0.5 size-4 shrink-0 text-rose-400" />
					) : t.level === "warning" ? (
						<Info className="mt-0.5 size-4 shrink-0 text-ember-400" />
					) : (
						<span className="toast-spark relative mt-0.5 shrink-0 text-moss-400">
							<CheckCircle2 className="icon-pop size-4" />
						</span>
					)}
					<span className="min-w-0 flex-1 wrap-anywhere text-ink-200">{t.message}</span>
					<button
						type="button"
						title={close}
						aria-label={close}
						onClick={() => dismissToast(t.id)}
						className="-my-1 -mr-1.5 shrink-0 rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100 focus-visible:ring-2 focus-visible:ring-ember-400 max-md:-my-2 max-md:p-2.5"
					>
						<X className="size-4" />
					</button>
				</div>
			))}
		</div>
	);
}
