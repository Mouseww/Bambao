/**
 * GitHub release downloads for users who cannot reach github.com (mainland China, mostly).
 * Each mirror is a prefix proxy: `<prefix>/https://github.com/...` serves the same file.
 * These are third-party services that come and go, so the list is replaceable with
 * BAMBAO_GITHUB_MIRRORS (comma-separated prefixes; "off" disables mirrors).
 */
export const DEFAULT_GITHUB_MIRRORS: readonly string[] = ["https://ghfast.top", "https://gh-proxy.com", "https://ghproxy.net", "https://mirror.ghproxy.com"];

/**
 * Binaries Bambao hosts itself on its Center (US server), tried before GitHub: `<base>/frp/v<version>/<asset>`.
 * Base is BAMBAO_DOWNLOAD_URL, else the Center URL (same default as packages/core/src/center.ts) plus /downloads.
 */
export function bambaoDownloadBase(env: NodeJS.ProcessEnv = process.env): string {
	const own = env.BAMBAO_DOWNLOAD_URL?.trim();
	const center = (env.BAMBAO_CENTER_URL?.trim() || "https://bambao.us.goldras.edu.kg").replace(/\/+$/, "");
	return (own || `${center}/downloads`).replace(/\/+$/, "");
}

/** Mirror prefixes in effect, without trailing slashes. */
export function githubMirrors(env: NodeJS.ProcessEnv = process.env): string[] {
	const raw = env.BAMBAO_GITHUB_MIRRORS?.trim();
	if (raw?.toLowerCase() === "off") return [];
	const list = raw ? raw.split(",") : [...DEFAULT_GITHUB_MIRRORS];
	return list.map((m) => m.trim().replace(/\/+$/, "")).filter((m) => /^https?:\/\//i.test(m));
}

/** The official URL first, then the same file through each mirror. Non-GitHub URLs are returned as they are. */
export function withMirrors(url: string, mirrors: readonly string[] = githubMirrors()): string[] {
	if (!url.startsWith("https://github.com/")) return [url];
	return [url, ...mirrors.map((m) => `${m}/${url}`)];
}
