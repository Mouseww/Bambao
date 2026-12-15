import { Download, LoaderCircle } from "lucide-react";
import { createContext, useContext, useEffect, useState } from "react";
import { defineMessages, useT } from "../lib/i18n.ts";
import { downloadFile, fileExists } from "../lib/download.ts";
import { openFile, pluginActive, useStore } from "../lib/store.ts";

const M = defineMessages({
	zh: { download: "下载" },
	en: { download: "Download" },
});

/**
 * Where file names in Markdown are looked up. Chats use the open session; pages without one (groups) provide their
 * own folder and existence check.
 */
export type FileScopeValue = { cwd: string; exists: (path: string) => Promise<boolean> };
export const FileScope = createContext<FileScopeValue | null>(null);
const InsideFileLink = createContext(false);

/** Whether `path` is a file the current scope can reach (null while asking), and the folder it is relative to. */
function useFileCheck(path: string): { exists: boolean | null; cwd: string } {
	const scope = useContext(FileScope);
	const sessionId = useStore((s) => s.session?.id);
	const sessionCwd = useStore((s) => s.session?.cwd ?? "");
	const [exists, setExists] = useState<boolean | null>(null);
	useEffect(() => {
		let live = true;
		setExists(null);
		const check = scope ? scope.exists(path) : sessionId ? fileExists(sessionId, path) : Promise.resolve(false);
		void check.then(
			(ok) => live && setExists(ok),
			() => live && setExists(false),
		);
		return () => {
			live = false;
		};
	}, [scope, sessionId, path]);
	return { exists, cwd: scope?.cwd ?? sessionCwd };
}

/** A small download button for the file at `path`; stops clicks so it can sit inside a clickable row. */
export function DownloadButton({ path, name, className = "" }: { path: string; name?: string; className?: string }) {
	const t = useT(M);
	const [busy, setBusy] = useState(false);
	return (
		<span
			role="button"
			tabIndex={0}
			title={t("download")}
			aria-label={t("download")}
			onClick={(e) => {
				e.stopPropagation();
				if (busy) return;
				setBusy(true);
				void downloadFile(path, name).finally(() => setBusy(false));
			}}
			onKeyDown={(e) => {
				if (e.key !== "Enter" && e.key !== " ") return;
				e.preventDefault();
				e.stopPropagation();
				if (busy) return;
				setBusy(true);
				void downloadFile(path, name).finally(() => setBusy(false));
			}}
			className={`inline-grid size-5 shrink-0 cursor-pointer place-items-center rounded text-ink-500 hover:bg-ink-800 hover:text-ink-100 ${className}`}
		>
			{busy ? <LoaderCircle className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
		</span>
	);
}

/** Inline code that names a file the open conversation really has: the code, then a download button. Any other inline code is left plain. */
export function PathCode({ path, children }: { path: string; children: React.ReactNode }) {
	if (useContext(InsideFileLink)) return <code>{children}</code>;
	return <InlineFile path={path}>{children}</InlineFile>;
}

function InlineFile({ path, children }: { path: string; children: React.ReactNode }) {
	const viewer = useStore((s) => pluginActive(s.plugins, "workbench"));
	const { exists, cwd } = useFileCheck(path);
	return (
		<>
			{exists ? (
				// Opens in the side viewer (the viewer is a plugin: without it a click downloads).
				<code
					className="path-link"
					title={path}
					role="link"
					tabIndex={0}
					onClick={() => (viewer ? openFile(path, cwd) : void downloadFile(path))}
					onKeyDown={(e) => {
						if (e.key === "Enter") e.currentTarget.click();
					}}
				>
					{children}
				</code>
			) : (
				<code>{children}</code>
			)}
			{exists && <DownloadButton path={path} className="ml-0.5 align-middle" />}
		</>
	);
}

/** File names open in the same viewer as inline paths. Keep the download action outside the link. */
export function FileLink({ path, children }: { path: string; children: React.ReactNode }) {
	const viewer = useStore((s) => pluginActive(s.plugins, "workbench"));
	const { exists, cwd } = useFileCheck(path);
	const label = <InsideFileLink.Provider value={true}>{children}</InsideFileLink.Provider>;
	if (!exists) return <span title={path}>{label}</span>;
	return (
		<>
			<a
				href={path}
				data-file-link=""
				title={path}
				onClick={(e) => {
					e.preventDefault();
					e.stopPropagation();
					if (viewer) openFile(path, cwd);
					else void downloadFile(path);
				}}
			>
				{label}
			</a>
			<DownloadButton path={path} className="ml-0.5 align-middle" />
		</>
	);
}
