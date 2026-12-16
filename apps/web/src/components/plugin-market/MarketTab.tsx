import clsx from "clsx";
import { compareVersions, PLUGIN_CATEGORIES, type MarketInstallState, type PluginCategory } from "@bambao/protocol";
import { ChevronLeft, LoaderCircle, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { promptDialog } from "../../lib/dialogs.ts";
import { useT } from "../../lib/i18n.ts";
import { toast } from "../../lib/store.ts";
import { Button, Empty, Input } from "../ui.tsx";
import { getPlugin, listPlugins, reportPlugin, type PluginDetail, type PluginSummary } from "./api.ts";
import { InstallDialog, type InstallTarget } from "./InstallDialog.tsx";
import { PM } from "./messages.ts";
import { CapabilityChips, Findings, PermissionList, PluginIcon } from "./parts.tsx";

type Installed = MarketInstallState["plugins"][number];

/** Install, update or "installed" for one market entry, given what this app has. */
function useAction(installed: readonly Installed[]) {
	return (name: string, version: string) => {
		const mine = installed.find((p) => p.name === name);
		if (!mine) return { kind: "install" as const, mine };
		return compareVersions(version, mine.version) > 0 ? { kind: "update" as const, mine } : { kind: "installed" as const, mine };
	};
}

export function MarketTab({ installed, localNames, onChanged }: { installed: readonly Installed[]; localNames: ReadonlySet<string>; onChanged: () => void }) {
	const t = useT(PM);
	const [q, setQ] = useState("");
	const [category, setCategory] = useState<PluginCategory | "all">("all");
	const [items, setItems] = useState<PluginSummary[] | null>(null);
	const [next, setNext] = useState<number | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [open, setOpen] = useState<string | null>(null);
	const [target, setTarget] = useState<InstallTarget | null>(null);
	const action = useAction(installed);

	const load = useCallback(
		async (offset = 0) => {
			setError(null);
			const r = await listPlugins({ q, category, offset });
			if (!r.ok) {
				setError(r.code === "offline" ? t("offline") : t("loadFailed", { msg: r.message ?? r.code }));
				if (!offset) setItems([]);
				return;
			}
			setItems((prev) => (offset ? [...(prev ?? []), ...r.data.items] : r.data.items));
			setNext(r.data.next);
		},
		[q, category, t],
	);
	useEffect(() => {
		const h = setTimeout(() => void load(), q ? 250 : 0);
		return () => clearTimeout(h);
	}, [load, q]);

	/** Opens the install dialog from a list entry: the permissions live in the detail, so it is fetched first. */
	const startFrom = async (name: string) => {
		const r = await getPlugin(name);
		if (!r.ok) return toast(r.message ?? t("loadFailed", { msg: r.code }), "error");
		setTarget(targetOf(r.data, installed));
	};

	if (open) return <Detail name={open} installed={installed} onBack={() => setOpen(null)} onInstall={setTarget} target={target} onCloseTarget={() => setTarget(null)} onChanged={onChanged} />;

	return (
		<div className="space-y-4">
			<div className="flex gap-2">
				<label className="relative flex-1">
					<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-500" />
					<Input className="w-full pl-9" placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
				</label>
				<Button variant="outline" onClick={() => void load()}>
					<RefreshCw className="size-4" /> {t("refresh")}
				</Button>
			</div>
			<div className="flex flex-wrap gap-1.5">
				{(["all", ...PLUGIN_CATEGORIES] as const).map((c) => (
					<button
						key={c}
						type="button"
						onClick={() => setCategory(c)}
						className={clsx("rounded-full border px-3 py-0.5 text-xs transition-colors", category === c ? "border-ink-100 bg-ink-100 text-ink-950" : "hairline text-ink-400 hover:text-ink-100")}
					>
						{c === "all" ? t("all") : t(`cat_${c}`)}
					</button>
				))}
			</div>
			{error && <p className="rounded-xl bg-ink-850 px-3 py-2 text-sm text-ink-400">{error}</p>}
			{items === null ? (
				<div className="grid place-items-center py-10 text-ink-500">
					<LoaderCircle className="size-5 animate-spin" />
				</div>
			) : items.length === 0 && !error ? (
				<Empty icon={<Search className="size-5" />} title={q || category !== "all" ? t("emptySearch") : t("empty")} />
			) : (
				<div className="grid gap-3 @3xl:grid-cols-2">
					{items.map((p) => {
						const a = action(p.name, p.version);
						const clash = a.kind === "install" && localNames.has(p.name);
						return (
							<div key={p.name} role="button" tabIndex={0} onClick={() => setOpen(p.name)} onKeyDown={(e) => e.key === "Enter" && setOpen(p.name)} className="flex cursor-pointer items-start gap-3 rounded-xl border hairline p-3.5 transition-colors hover:bg-ink-900/60">
								<PluginIcon icon={p.icon} />
								<div className="min-w-0 flex-1">
									<div className="flex items-center gap-1.5">
										<b className="truncate text-sm">{p.displayName}</b>
										<span className="truncate rounded bg-ink-850 px-1.5 font-mono text-[11px] text-ink-500">{p.name}</span>
									</div>
									<p className="mt-0.5 mb-2 line-clamp-2 text-xs text-ink-400">{p.description}</p>
									<div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-ink-500">
										{p.author && <span>{p.author.nickname}</span>}
										<span>{t("installs", { n: p.installs })}</span>
										<CapabilityChips caps={p.capabilities} />
									</div>
								</div>
								<div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} role="presentation">
									{a.kind === "installed" ? (
										<span className="text-xs text-moss-400">{t("installed")}</span>
									) : (
										<Button variant="outline" className="px-2.5 py-1 text-xs" disabled={clash} onClick={() => void startFrom(p.name)}>
											{a.kind === "update" ? t("updateTo", { v: p.version }) : t("install")}
										</Button>
									)}
								</div>
							</div>
						);
					})}
				</div>
			)}
			{next !== null && (
				<div className="flex justify-center">
					<Button variant="outline" onClick={() => void load(next)}>
						{t("loadMore")}
					</Button>
				</div>
			)}
			{target && <InstallDialog target={target} onClose={() => setTarget(null)} onDone={onChanged} />}
		</div>
	);
}

function targetOf(d: PluginDetail, installed: readonly Installed[]): InstallTarget {
	const mine = installed.find((p) => p.name === d.name);
	const update = mine && compareVersions(d.version, mine.version) > 0;
	return {
		name: d.name,
		displayName: d.displayName,
		icon: d.icon,
		version: d.version,
		author: d.author?.nickname ?? null,
		permissions: d.manifest.permissions,
		tools: d.analysis.registers.tools,
		commands: d.analysis.registers.commands,
		...(update ? { before: mine.permissions, note: d.note } : {}),
	};
}

function Detail({ name, installed, onBack, onInstall, target, onCloseTarget, onChanged }: { name: string; installed: readonly Installed[]; onBack: () => void; onInstall: (t: InstallTarget) => void; target: InstallTarget | null; onCloseTarget: () => void; onChanged: () => void }) {
	const t = useT(PM);
	const [d, setD] = useState<PluginDetail | null>(null);
	const [error, setError] = useState<string | null>(null);
	const action = useAction(installed);

	useEffect(() => {
		void getPlugin(name).then((r) => (r.ok ? setD(r.data) : setError(r.code === "offline" ? t("offline") : t("loadFailed", { msg: r.message ?? r.code }))));
	}, [name, t]);

	const report = async () => {
		const reason = await promptDialog(t("reportPrompt"));
		if (!reason?.trim()) return;
		const r = await reportPlugin(name, reason.trim());
		if (r.ok) toast(t("reported"));
	};

	const a = d ? action(d.name, d.version) : null;
	const kb = d ? Math.max(1, Math.round(d.files.reduce((s, f) => s + f.bytes, 0) / 1024)) : 0;

	return (
		<div className="space-y-4">
			<button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-200">
				<ChevronLeft className="size-4" /> {t("back")}
			</button>
			{error && <p className="rounded-xl bg-ink-850 px-3 py-2 text-sm text-ink-400">{error}</p>}
			{!d && !error && (
				<div className="grid place-items-center py-10 text-ink-500">
					<LoaderCircle className="size-5 animate-spin" />
				</div>
			)}
			{d && a && (
				<div className="flex flex-col gap-6 @3xl:flex-row">
					<div className="min-w-0 flex-1 space-y-5">
						<div className="flex items-center gap-3.5">
							<PluginIcon icon={d.icon} size="lg" />
							<div className="min-w-0 flex-1">
								<h3 className="text-lg font-semibold">{d.displayName}</h3>
								<p className="text-sm text-ink-400">{d.description}</p>
							</div>
							{a.kind === "installed" ? (
								<span className="text-sm text-moss-400">{t("installed")}</span>
							) : (
								<Button variant="primary" onClick={() => onInstall(targetOf(d, installed))}>
									{a.kind === "update" ? t("updateTo", { v: d.version }) : t("install")}
								</Button>
							)}
						</div>
						<section className="space-y-2">
							<h4 className="text-xs font-semibold text-ink-300">{t("canDo")}</h4>
							<PermissionList permissions={d.manifest.permissions} tools={d.analysis.registers.tools} commands={d.analysis.registers.commands} />
						</section>
						<section className="space-y-2">
							<h4 className="text-xs font-semibold text-ink-300">{t("analysis")}</h4>
							<Findings findings={d.analysis.findings} />
						</section>
					</div>
					<aside className="w-full shrink-0 space-y-4 text-xs text-ink-400 @3xl:w-60">
						<dl className="grid grid-cols-[4.5rem_1fr] gap-x-3 gap-y-1.5">
							{d.author && (
								<>
									<dt className="text-ink-500">{t("author")}</dt>
									<dd className="text-ink-200">{d.author.nickname}</dd>
								</>
							)}
							<dt className="text-ink-500">{t("version")}</dt>
							<dd className="font-mono text-ink-200">{d.version}</dd>
							<dt className="text-ink-500">{t("category")}</dt>
							<dd className="text-ink-200">{t(`cat_${d.category}`)}</dd>
							{d.manifest.license && (
								<>
									<dt className="text-ink-500">{t("license")}</dt>
									<dd className="text-ink-200">{d.manifest.license}</dd>
								</>
							)}
							<dt className="text-ink-500">{t("files")}</dt>
							<dd className="text-ink-200">{t("filesValue", { n: d.files.length, kb })}</dd>
							<dt className="text-ink-500">{t("installsLabel")}</dt>
							<dd className="text-ink-200">{d.installs}</dd>
						</dl>
						{d.versions.length > 0 && (
							<div>
								<h4 className="mb-1.5 font-semibold text-ink-300">{t("versions")}</h4>
								<ul className="divide-y divide-[rgb(var(--hair)/0.08)]">
									{d.versions.map((v) => (
										<li key={v.version} className="py-1.5">
											<b className="mr-1.5 font-mono font-medium text-ink-200">{v.version}</b>
											{v.note}
										</li>
									))}
								</ul>
							</div>
						)}
						<div className="flex gap-3">
							{d.manifest.homepage && (
								<a href={d.manifest.homepage} target="_blank" rel="noreferrer" className="hover:text-ink-200">
									{t("homepage")}
								</a>
							)}
							<button type="button" onClick={() => void report()} className="hover:text-ink-200">
								{t("report")}
							</button>
						</div>
					</aside>
				</div>
			)}
			{target && <InstallDialog target={target} onClose={onCloseTarget} onDone={onChanged} />}
		</div>
	);
}
