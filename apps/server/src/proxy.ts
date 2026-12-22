// Outgoing requests from this process (OAuth sign-ins, model catalogs, market downloads) should take the same route as the
// user's browser. Node's fetch ignores both the proxy environment variables and the Windows system proxy by default, so a
// sign-in whose browser step works through a proxy fails at the token exchange, which Node makes directly.
//
// proxy-env.ts applies it once at startup. Set BAMBAO_PROXY=off to leave networking untouched.
import { spawn } from "node:child_process";
import * as http from "node:http";

export interface ProxyChoice {
	url: string;
	/** Hosts that must not use it, in NO_PROXY syntax. */
	bypass: string[];
	source: "env" | "system";
}

const LOOPBACK = ["localhost", "127.0.0.1", "::1"];

/** Pulls the proxy out of `reg query "HKCU\...\Internet Settings"` output; undefined when it is off or unusable. */
export function parseWindowsProxy(output: string): { url: string; bypass: string[] } | undefined {
	const enabled = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(output);
	if (!enabled || Number.parseInt(enabled[1] ?? "0", 16) === 0) return undefined;
	const server = /ProxyServer\s+REG_SZ\s+(\S+)/i.exec(output)?.[1];
	if (!server) return undefined;
	// "host:port" for every protocol, or "http=host:port;https=host:port;socks=host:port".
	const picked = server.includes("=") ? (/https=([^;]+)/.exec(server)?.[1] ?? /http=([^;]+)/.exec(server)?.[1]) : server;
	if (!picked) return undefined;
	const url = picked.includes("://") ? picked : `http://${picked}`;
	const override = /ProxyOverride\s+REG_SZ\s+(.+)/i.exec(output)?.[1]?.trim() ?? "";
	// `<local>` means plain host names; the loopback names are always added anyway. `*.corp.com` becomes `.corp.com`.
	const bypass = override
		.split(";")
		.map((h) => h.trim())
		.filter((h) => h && h !== "<local>")
		.map((h) => (h.startsWith("*.") ? h.slice(1) : h))
		.filter((h) => !h.includes("*"));
	return { url, bypass };
}

export async function detectProxy(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<ProxyChoice | undefined> {
	const fromEnv = env.HTTPS_PROXY ?? env.https_proxy ?? env.ALL_PROXY ?? env.all_proxy ?? env.HTTP_PROXY ?? env.http_proxy;
	if (fromEnv) return { url: fromEnv, bypass: [], source: "env" };
	if (platform !== "win32") return undefined;
	const stdout = await new Promise<string>((resolvePromise) => {
		const child = spawn("reg", ["query", String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`], { windowsHide: true });
		let out = "";
		child.stdout?.setEncoding("utf8").on("data", (d: string) => (out += d));
		const timer = setTimeout(() => child.kill(), 5000);
		const done = () => {
			clearTimeout(timer);
			resolvePromise(out);
		};
		child.on("error", done);
		child.on("close", done);
	});
	const found = parseWindowsProxy(stdout);
	return found && { ...found, source: "system" };
}

export function mergeNoProxy(current: string | undefined, extra: readonly string[]): string {
	const have = (current ?? "").split(",").map((h) => h.trim()).filter(Boolean);
	return [...have, ...extra.filter((h) => !have.includes(h))].join(",");
}

/** Returns the proxy now in use, if any. */
export async function enableGlobalProxy(): Promise<string | undefined> {
	if (process.env.BAMBAO_PROXY === "off") return undefined;
	const found = await detectProxy();
	// undici cannot speak SOCKS; leave those setups alone rather than breaking every request.
	if (!found || /^socks/i.test(found.url)) return undefined;
	if (found.source === "system") {
		process.env.HTTPS_PROXY ??= found.url;
		process.env.HTTP_PROXY ??= found.url;
	}
	process.env.NO_PROXY = mergeNoProxy(process.env.NO_PROXY ?? process.env.no_proxy, [...LOOPBACK, ...found.bypass]);
	try {
		const setter = (http as unknown as { setGlobalProxyFromEnv?: () => void }).setGlobalProxyFromEnv;
		if (typeof setter === "function") {
			setter();
		} else {
			// Node before 24.5: undici is bundled with the app's dependencies.
			const specifier = "undici"; // not a declared dependency of this package, so keep it out of static resolution
			const undici = (await import(specifier)) as unknown as { setGlobalDispatcher: (d: unknown) => void; EnvHttpProxyAgent: new () => unknown };
			undici.setGlobalDispatcher(new undici.EnvHttpProxyAgent());
		}
		return found.url;
	} catch (err) {
		console.warn(`[bambao] 无法启用代理 ${found.url}：${err instanceof Error ? err.message : err}`);
		return undefined;
	}
}
