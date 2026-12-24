import type { Update } from "@tauri-apps/plugin-updater";
import { create } from "zustand";
import { isAndroid, isDesktopShell, isTauri, loadMode, localSupported, restartLocalBackend } from "./backend.ts";
import { usePrefs } from "./prefs.ts";
import { useStore } from "./store.ts";
import { isNewer, isPrerelease } from "./version.ts";

export type UpdatePhase = "idle" | "checking" | "uptodate" | "available" | "installing" | "error";

interface UpdaterState {
	phase: UpdatePhase;
	version: string | null;
	notes: string | null;
	error: string | null;
	/** The prompt dialog is hidden once dismissed; the settings button can reopen it. */
	dismissed: boolean;
	/** Download progress while installing: bytes received, and the total (null when the server did not say). */
	received: number;
	total: number | null;
	/** True once the download is done and the app is stopping the server / installing. */
	downloaded: boolean;
	/** The offered version is a preview build (pre-release channel). */
	preview: boolean;
}

export const useUpdater = create<UpdaterState>(() => ({
	phase: "idle",
	version: null,
	notes: null,
	error: null,
	dismissed: false,
	received: 0,
	total: null,
	downloaded: false,
	preview: false,
}));

/** Resolves the running download's cancel race. The updater plugin cannot abort the transfer itself, so a cancel
 *  stops waiting for it and never installs it; the next attempt starts a fresh download. */
let cancelDownload: (() => void) | null = null;

/** Cancels the update download in progress (no-op once it is finished and installing). */
export function cancelUpdate(): void {
	if (!useUpdater.getState().downloaded) cancelDownload?.();
}

let pending: Update | null = null;
/** Desktop: the manifest of the pending update and the sources it can be fetched through; `index` is the one in use. */
let route: { manifest: string; prefixes: string[]; index: number } | null = null;
/** Android: where the new APK can be downloaded from, the next one to try first. */
let apkUrls: string[] = [];

/** Longest a download may go without receiving anything before the next source is tried. */
const STALL_MS = 30_000;

const RELEASES_PAGE = "https://github.com/Mouseww/Bambao/releases/";
const LATEST_MANIFEST = `${RELEASES_PAGE}latest/download/latest.json`;
const RELEASES_API = "https://api.github.com/repos/Mouseww/Bambao/releases/latest";
/** Includes pre-releases, which `/releases/latest` never returns. */
const RELEASES_LIST_API = "https://api.github.com/repos/Mouseww/Bambao/releases?per_page=20";

interface GhRelease {
	tag_name?: string;
	body?: string;
	draft?: boolean;
	assets?: { name: string; browser_download_url: string }[];
}

/** Where a release file or listing can be fetched from (GitHub mirrors first, see the app's `mirrors.rs`). */
async function githubSources(url: string): Promise<{ prefixes: string[]; body: string }> {
	const { invoke } = await import("@tauri-apps/api/core");
	return invoke<{ prefixes: string[]; body: string }>("github_sources", { url });
}

async function githubJson<T>(url: string): Promise<T> {
	return JSON.parse((await githubSources(url)).body) as T;
}

/** A release file's address, ignoring anything a mirror may have put there that is not on this app's release page. */
function releaseAsset(release: GhRelease | null, match: (name: string) => boolean): string | undefined {
	const url = release?.assets?.find((a) => match(a.name))?.browser_download_url;
	return url?.startsWith(RELEASES_PAGE) ? url : undefined;
}

/** The newest published release by version, previews included. */
async function newestRelease(): Promise<GhRelease | null> {
	const list = (await githubJson<GhRelease[]>(RELEASES_LIST_API)).filter((x) => x.tag_name && !x.draft);
	return list.reduce<GhRelease | null>((best, x) => (!best || isNewer(x.tag_name!, best.tag_name!) ? x : best), null);
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Desktop uses the signed Tauri updater; Android (no such plugin) installs the APK from the release page. */
export async function updaterSupported(): Promise<boolean> {
	return (isDesktopShell() && (await localSupported())) || (isTauri() && isAndroid());
}

async function checkAndroid(silent: boolean): Promise<void> {
	useUpdater.setState({ phase: "checking", error: null });
	try {
		const release = usePrefs.getState().previewChannel ? await newestRelease() : await githubJson<GhRelease>(RELEASES_API);
		if (!release) throw new Error("no release");
		const tag = release.tag_name ?? "";
		const apk = releaseAsset(release, (name) => /android.*\.apk$/i.test(name));
		if (!tag || !isNewer(tag, __APP_VERSION__) || !apk) {
			apkUrls = [];
			useUpdater.setState({ phase: silent ? "idle" : "uptodate" });
			return;
		}
		// The APK is too large to probe; the manifest beside it shows which mirrors serve this release's files.
		const manifest = releaseAsset(release, (name) => name === "latest.json") ?? LATEST_MANIFEST;
		const prefixes = await githubSources(manifest).then((s) => s.prefixes, () => [""]);
		apkUrls = prefixes.map((prefix) => prefix + apk);
		useUpdater.setState({ phase: "available", version: tag.replace(/^v/, ""), notes: release.body ?? null, dismissed: false, preview: isPrerelease(tag) });
	} catch (e) {
		useUpdater.setState(silent ? { phase: "idle" } : { phase: "error", error: errText(e) });
	}
}

/** Checks `manifest` and prepares the download through `prefix`. The plugin's JS `check()` cannot change either, hence
 *  the app command `updater_check_at`. */
async function checkThrough(manifest: string, prefix: string): Promise<Update | null> {
	const { invoke } = await import("@tauri-apps/api/core");
	const { Update } = await import("@tauri-apps/plugin-updater");
	const endpoints = [...new Set([prefix + manifest, manifest])];
	const meta = await invoke<ConstructorParameters<typeof Update>[0] | null>("updater_check_at", { endpoints, mirror: prefix });
	return meta ? new Update(meta) : null;
}

/** Desktop: the newest stable release, or with the preview channel the newest of all, fetched through a mirror. */
async function checkMirrored(preview: boolean): Promise<Update | null> {
	const manifest = preview ? releaseAsset(await newestRelease(), (name) => name === "latest.json") : LATEST_MANIFEST;
	if (!manifest) return null;
	const { prefixes } = await githubSources(manifest);
	const update = await checkThrough(manifest, prefixes[0] ?? "");
	route = { manifest, prefixes, index: 0 };
	return update;
}

/** `silent` checks (startup) never surface "up to date" or errors. */
export async function checkForUpdate(silent = false): Promise<void> {
	const { phase } = useUpdater.getState();
	if (phase === "checking" || phase === "installing" || !(await updaterSupported())) return;
	if (isAndroid()) return checkAndroid(silent);
	useUpdater.setState({ phase: "checking", error: null });
	try {
		const { check } = await import("@tauri-apps/plugin-updater");
		// When no source works (or the preview lookup fails), the built-in stable endpoints are still tried.
		route = null;
		const update = await checkMirrored(usePrefs.getState().previewChannel).catch(() => check());
		if (!update) {
			pending = null;
			useUpdater.setState({ phase: silent ? "idle" : "uptodate" });
			return;
		}
		pending = update;
		useUpdater.setState({ phase: "available", version: update.version, notes: update.body ?? null, dismissed: false, preview: isPrerelease(update.version) });
	} catch (e) {
		useUpdater.setState(silent ? { phase: "idle" } : { phase: "error", error: errText(e) });
	}
}

export function dismissUpdate(): void {
	useUpdater.setState({ dismissed: true });
}

export function showUpdate(): void {
	useUpdater.setState({ dismissed: false });
}

/** Hands the APK link to the system, which downloads it and offers the install; the dialog stays so the user can retry. */
async function installAndroid(): Promise<void> {
	const [url, ...rest] = apkUrls;
	if (!url) return;
	// The system downloads it, so a failure is not seen here: tapping again uses the next source.
	apkUrls = [...rest, url];
	try {
		const { openUrl } = await import("@tauri-apps/plugin-opener");
		await openUrl(url);
	} catch (e) {
		useUpdater.setState({ phase: "error", error: errText(e), dismissed: false });
	}
}

/** No agent is working: no chat is streaming and no session in the list is running (automations and goals show up there too). */
export function agentsIdle(): boolean {
	const s = useStore.getState();
	return s.booted && s.conn === "open" && !s.pendingWorkspace && !s.session?.isStreaming && !s.sessions.some((x) => x.running);
}

const IDLE_TICK_MS = 30_000;
/** How long everything must stay quiet before an update is installed on its own. */
const IDLE_NEEDED_MS = 2 * 60_000;
const RECHECK_MS = 6 * 60 * 60_000;

/**
 * Idle auto-update (desktop, setting "Update when idle", on by default): checks for a new version every few hours and, once
 * no agent has been running for two minutes, downloads and installs it. If an agent starts while the download runs, the
 * install (which restarts the backend) waits until it is quiet again. Returns the stop function.
 */
export function startIdleUpdater(): () => void {
	if (!isDesktopShell() || isAndroid()) return () => {};
	let idleSince: number | null = null;
	// A short run can start and finish between two timer ticks, including during a download.
	const unsubscribe = useStore.subscribe(() => {
		if (idleSince !== null && !agentsIdle()) idleSince = null;
	});
	let active = true;
	const idleLongEnough = () => {
		if (!agentsIdle()) idleSince = null;
		else idleSince ??= Date.now();
		return idleSince !== null && Date.now() - idleSince >= IDLE_NEEDED_MS;
	};
	let lastCheck = Date.now();
	let busy = false;
	const tick = async () => {
		if (busy) return;
		if (!usePrefs.getState().idleUpdate || !agentsIdle() || useUpdater.getState().dismissed) {
			idleSince = null;
			return;
		}
		idleSince ??= Date.now();
		const { phase } = useUpdater.getState();
		if (phase === "installing" || phase === "checking") return;
		if (phase !== "available" && Date.now() - lastCheck > RECHECK_MS) {
			lastCheck = Date.now();
			await checkForUpdate(true);
		}
		const current = useUpdater.getState();
		if (!active || current.phase !== "available" || current.dismissed || !idleLongEnough()) return;
		busy = true;
		try {
			// The dialog is for updates the user decides on; this one happens quietly.
			useUpdater.setState({ dismissed: true });
			await installUpdate({ idleLongEnough, active: () => active && usePrefs.getState().idleUpdate });
		} finally {
			idleSince = null;
			busy = false;
		}
	};
	const timer = setInterval(() => void tick(), IDLE_TICK_MS);
	return () => {
		active = false;
		unsubscribe();
		clearInterval(timer);
	};
}

type DownloadHandler = NonNullable<Parameters<Update["download"]>[0]>;

/** One download attempt, given up when nothing arrives for `STALL_MS`. The plugin cannot abort a transfer, so a stalled
 *  one is only left behind and ignored. */
function downloadWatched(update: Update, onEvent: DownloadHandler): Promise<void> {
	return new Promise((resolve, reject) => {
		let stalled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const arm = () => {
			clearTimeout(timer);
			timer = setTimeout(() => {
				stalled = true;
				reject(new Error("download stalled"));
			}, STALL_MS);
		};
		arm();
		update
			.download((ev) => {
				if (stalled) return;
				arm();
				onEvent(ev);
			})
			.finally(() => clearTimeout(timer))
			.then(resolve, reject);
	});
}

/** Moves to the next source of the pending update. */
async function nextSource(): Promise<Update> {
	if (!route) throw new Error("no other source");
	route = { ...route, index: (route.index + 1) % route.prefixes.length };
	const update = await checkThrough(route.manifest, route.prefixes[route.index]!);
	if (!update) throw new Error("this source does not offer the update");
	pending = update;
	return update;
}

/** Downloads the pending update, switching sources until one delivers it. Returns the one that did. */
async function downloadFromAnySource(first: Update, onEvent: DownloadHandler, cancelled: () => boolean): Promise<Update> {
	let failure: unknown;
	const attempts = route?.prefixes.length || 1;
	for (let attempt = 0; attempt < attempts && !cancelled(); attempt++) {
		try {
			const update = attempt === 0 ? first : await nextSource();
			if (cancelled()) break;
			await downloadWatched(update, onEvent);
			return update;
		} catch (e) {
			failure = e;
		}
	}
	throw failure ?? new Error("download cancelled");
}

/** A background download can finish during a run. Keep the verified package until the next quiet period. */
export async function installUpdate(background?: { idleLongEnough: () => boolean; active: () => boolean }): Promise<void> {
	if (isAndroid()) return installAndroid();
	const first = pending;
	if (!first || useUpdater.getState().phase === "installing") return;
	let stopped = false;
	useUpdater.setState({ phase: "installing", error: null, received: 0, total: null, downloaded: false });
	let abandoned = false;
	const cancelled = new Promise<"cancelled">((resolve) => {
		cancelDownload = () => {
			abandoned = true;
			resolve("cancelled");
		};
	});
	try {
		const { invoke } = await import("@tauri-apps/api/core");
		let received = 0;
		let lastPaint = 0;
		const onEvent: DownloadHandler = (ev) => {
			if (abandoned) return;
			if (ev.event === "Started") {
				received = 0;
				useUpdater.setState({ received, total: ev.data.contentLength ?? null });
			} else if (ev.event === "Progress") {
				received += ev.data.chunkLength;
				const now = Date.now();
				if (now - lastPaint >= 150 && cancelDownload) {
					lastPaint = now;
					useUpdater.setState({ received });
				}
			}
		};
		const done = downloadFromAnySource(first, onEvent, () => abandoned);
		const update = await Promise.race([done, cancelled]);
		if (update === "cancelled") {
			done.catch(() => {});
			useUpdater.setState({ phase: "available", dismissed: false });
			return;
		}
		while (background) {
			if (!background.active()) {
				useUpdater.setState({ phase: "available", dismissed: false, downloaded: false });
				return;
			}
			if (background.idleLongEnough()) break;
			await new Promise((resolve) => setTimeout(resolve, 10_000));
		}
		useUpdater.setState({ downloaded: true, received });
		cancelDownload = null;
		if (loadMode() === "local") {
			await invoke("stop_local_backend");
			stopped = true;
		}
		await update.install();
		await invoke("relaunch_app");
	} catch (e) {
		let error = errText(e);
		if (stopped && loadMode() === "local") {
			try {
				await restartLocalBackend();
			} catch (recovery) {
				error += `\n${errText(recovery)}`;
			}
		}
		useUpdater.setState({ phase: "error", error, dismissed: false });
	} finally {
		cancelDownload = null;
	}
}
