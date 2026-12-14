import clsx from "clsx";
import { ChevronDown, ChevronLeft, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import type { ModelInfo, RuntimeInfo } from "@bambao/protocol";
import { localizeError } from "../../lib/errors.ts";
import { defineMessages, useT } from "../../lib/i18n.ts";
import { loadRemoteModels, type RemoteShare } from "../../lib/remotes.ts";
import { usePopover } from "../TitleBar.tsx";

const M = defineMessages({
	zh: {
		pick: "用这台设备的 Agent 和模型新建会话",
		agents: "Agent",
		models: "模型",
		back: "返回",
		loading: "读取中",
		noModels: "没有可用的模型",
		defaultModel: "默认模型",
		failed: "读取模型失败：{e}",
	},
	en: {
		pick: "New chat with this device's agent and model",
		agents: "Agent",
		models: "Models",
		back: "Back",
		loading: "Loading",
		noModels: "No models available",
		defaultModel: "Default model",
		failed: "Could not load models: {e}",
	},
});

/**
 * Next to a shared workspace's "+": lists the agents of the device that shared it and the models each can use (its own
 * login and its gateways), and starts the chat there with the pair picked. Nothing is switched on this device.
 */
export function SharedAgentPicker({ remote, busy, onStart }: { remote: RemoteShare; busy: boolean; onStart: (runtime: RuntimeInfo, model?: ModelInfo) => void }) {
	const t = useT(M);
	const { open, setOpen, ref } = usePopover();
	const [agent, setAgent] = useState<RuntimeInfo | null>(null);
	const [models, setModels] = useState<ModelInfo[] | null>(null);
	const [error, setError] = useState("");

	useEffect(() => {
		if (!agent) return;
		let live = true;
		setModels(null);
		setError("");
		loadRemoteModels(remote.id, agent).then(
			(list) => live && setModels(list),
			(err) => live && (setModels([]), setError(localizeError(err instanceof Error ? err.message : String(err)))),
		);
		return () => {
			live = false;
		};
	}, [agent, remote.id]);

	if (remote.runtimes.length === 0) return null;
	const close = () => {
		setOpen(false);
		setAgent(null);
	};
	const start = (a: RuntimeInfo, m?: ModelInfo) => {
		close();
		onStart(a, m);
	};

	return (
		<div ref={ref} className="relative">
			<button type="button" disabled={busy} onClick={() => (open ? close() : setOpen(true))} className="rounded p-0.5 text-ink-500 hover:bg-ink-700 hover:text-ember-300 disabled:opacity-40" title={t("pick")} aria-label={t("pick")}>
				<ChevronDown className="size-3.5" />
			</button>
			{open && (
				<div className="absolute top-full right-0 z-30 mt-1 w-64 overflow-hidden rounded-xl border hairline bg-ink-900 py-1 shadow-xl">
					{!agent ? (
						<>
							<div className="px-3 pt-1.5 pb-1 text-xs text-ink-500">{t("agents")}</div>
							{remote.runtimes.map((a) => (
								<button key={a.id} type="button" onClick={() => setAgent(a)} className="flex w-full items-center px-3 py-1.5 text-left text-sm text-ink-200 hover:bg-ink-800">
									<span className="min-w-0 flex-1 truncate">{a.name}</span>
									{a.health.version && <span className="font-mono text-xs text-ink-500">{a.health.version}</span>}
								</button>
							))}
						</>
					) : (
						<>
							<button type="button" onClick={() => setAgent(null)} className="flex w-full items-center gap-1 px-2 pt-1.5 pb-1 text-left text-xs text-ink-400 hover:text-ink-200">
								<ChevronLeft className="size-3.5" />
								{agent.name} · {t("models")}
							</button>
							<button type="button" onClick={() => start(agent)} className="w-full px-3 py-1.5 text-left text-sm text-ink-200 hover:bg-ink-800">
								{t("defaultModel")}
							</button>
							<div className="max-h-64 overflow-y-auto">
								{models === null && (
									<div className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-ink-500">
										<LoaderCircle className="size-3.5 animate-spin" />
										{t("loading")}
									</div>
								)}
								{models?.length === 0 && <div className={clsx("px-3 py-1.5 text-xs", error ? "text-rose-400" : "text-ink-500")}>{error ? t("failed", { e: error }) : t("noModels")}</div>}
								{models?.map((m) => (
									<button key={`${m.provider}/${m.id}`} type="button" onClick={() => start(agent, m)} className="block w-full px-3 py-1.5 text-left hover:bg-ink-800" title={`${m.provider}/${m.id}`}>
										<span className="block truncate text-sm text-ink-200">{m.name || m.id}</span>
										<span className="block truncate text-xs text-ink-500">{m.provider}</span>
									</button>
								))}
							</div>
						</>
					)}
				</div>
			)}
		</div>
	);
}
