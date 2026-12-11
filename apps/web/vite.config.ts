import { readFileSync } from "node:fs";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const backend = process.env.BAMBAO_DEV_BACKEND ?? "http://127.0.0.1:7420";
// The release workflow already requires this file's version to equal the tag.
const { version } = JSON.parse(readFileSync(new URL("../desktop/src-tauri/tauri.conf.json", import.meta.url), "utf8")) as { version: string };

const legacy = process.env.WEB_BUILD_TARGET === "legacy-safari";
// Safari before 16.4 rejects regex lookbehind at parse time, which blanks the whole app; the one literal that uses it is rewritten without it.
const noLookbehind = {
	name: "no-regex-lookbehind",
	enforce: "pre" as const,
	transform(code: string, id: string) {
		if (!legacy || !id.includes("mdast-util-gfm-autolink-literal")) return null;
		const from = String.raw`/(?<=^|\s|\p{P}|\p{S})([-.\w+]+)@`;
		return code.includes(from) ? code.replace(from, String.raw`/([-.\w+]+)@`) : null;
	},
};

// Fontsource lists a .woff fallback next to every .woff2; every WebView Bambao runs in reads woff2, so the fallbacks only
// doubled the installer (the CJK serif alone is ~300 subsets per format). Drop them from the CSS and the output.
// Small subsets are inlined as data: URLs, the rest are files.
const WOFF_FALLBACK = /,\s*url\(["']?(data:font\/woff;base64,[^)"']+|[^)"']+?\.woff)["']?\)\s*format\(["']?woff["']?\)/g;
const woff2Only = {
	name: "woff2-only",
	apply: "build" as const,
	generateBundle(_options: unknown, bundle: Record<string, { type: string; fileName: string; source?: string | Uint8Array }>) {
		const dropped = new Set<string>();
		for (const file of Object.values(bundle)) {
			if (file.type !== "asset" || !file.fileName.endsWith(".css") || typeof file.source !== "string") continue;
			file.source = file.source.replace(WOFF_FALLBACK, (_all, url: string) => {
				dropped.add(url.split("/").pop() as string);
				return "";
			});
		}
		for (const name of Object.keys(bundle)) if (name.endsWith(".woff") && dropped.has(name.split("/").pop() as string)) delete bundle[name];
	},
};

export default defineConfig({
	plugins: [noLookbehind, react(), tailwindcss(), woff2Only],
	define: { __APP_VERSION__: JSON.stringify(version) },
	clearScreen: false,
	server: {
		port: 5173,
		strictPort: true,
		proxy: {
			"/ws": { target: backend.replace(/^http/, "ws"), ws: true },
			"/api": backend,
			"/plugins": backend,
		},
	},
	// WEB_BUILD_TARGET=legacy-safari is the macOS 10.15 build, whose WebView stops at Safari 15.
	build: { target: process.env.WEB_BUILD_TARGET === "legacy-safari" ? ["es2020", "safari15"] : "es2022", chunkSizeWarningLimit: 1500 },
});
