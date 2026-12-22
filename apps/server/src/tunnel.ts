import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { TunnelStatus } from "@bambao/protocol";
import { withMirrors } from "./mirrors.ts";
import { detectProxy } from "./proxy.ts";

/** `spawnSync` blocks the whole event loop (every WebSocket request stalls) for as long as the child runs; this is the async equivalent, with the same `{status, stdout, stderr, error}` shape used below. */
export function runAsync(cmd: string, args: readonly string[], opts: { encoding?: "utf8"; windowsHide?: boolean; timeout?: number } = {}): Promise<{ status: number | null; stdout: string; stderr: string; error?: Error }> {
	return new Promise((resolvePromise) => {
		let child: ChildProcess;
		try {
			child = spawn(cmd, args, { windowsHide: opts.windowsHide });
		} catch (error) {
			resolvePromise({ status: null, stdout: "", stderr: "", error: error instanceof Error ? error : new Error(String(error)) });
			return;
		}
		let stdout = "";
		let stderr = "";
		if (opts.encoding === "utf8") {
			child.stdout?.setEncoding("utf8").on("data", (d: string) => (stdout += d));
			child.stderr?.setEncoding("utf8").on("data", (d: string) => (stderr += d));
		}
		const timer = opts.timeout ? setTimeout(() => child.kill(), opts.timeout) : undefined;
		child.on("error", (error) => {
			clearTimeout(timer);
			resolvePromise({ status: null, stdout, stderr, error });
		});
		child.on("close", (status) => {
			clearTimeout(timer);
			resolvePromise({ status, stdout, stderr });
		});
	});
}

const RELEASE = "https://github.com/cloudflare/cloudflared/releases/latest/download";
const URL_RE = /https:\/\/([a-z0-9-]+\.trycloudflare\.com)/gi;

/** A failure caused by reaching GitHub or Cloudflare; the UI tells the user to check the network and retry. */
export class NetworkError extends Error {}

/** Proxy for downloads: env vars first, then the Windows system proxy. Node's own fetch ignores both. */
export async function proxyUrl(): Promise<string | undefined> {
	return (await detectProxy())?.url;
}

async function sha256File(path: string): Promise<string> {
	return createHash("sha256").update(await readFile(path)).digest("hex");
}

/**
 * Downloads with curl (ships with Windows 10+, macOS and most Linux), which honours the proxy.
 * GitHub release URLs are tried directly first, then through the mirrors in mirrors.ts, so a network
 * that cannot reach github.com still gets the file. Other URLs are fetched once.
 */
export async function fetchFile(url: string | readonly string[], dest: string, what = "cloudflared", expectedSha256?: string): Promise<void> {
	const proxy = await proxyUrl();
	const urls = typeof url === "string" ? withMirrors(url) : [...url];
	const multi = urls.length > 1;
	let last = "";
	for (const u of urls) {
		// With fallbacks available an unreachable host should fail fast instead of burning a minute.
		const args = ["-fL", "--retry", multi ? "1" : "2", "--connect-timeout", multi ? "8" : "20", "--max-time", "300", "-o", dest, ...(proxy ? ["-x", proxy] : []), u];
		const r = await runAsync("curl", args, { encoding: "utf8", windowsHide: true });
		if (r.error) throw new Error(`下载 ${what} 需要 curl，请安装 curl 或手动安装 ${what} 并加入 PATH`);
		if (r.status === 0) {
			// A pinned hash makes any source, including a third-party mirror, safe to use: a wrong file is dropped and the next source tried.
			if (!expectedSha256 || (await sha256File(dest)) === expectedSha256) return;
			last = "文件校验失败（SHA-256 不符）";
		} else last = (r.stderr ?? "").trim().split("\n").pop() ?? "";
		await rm(dest, { force: true });
	}
	throw new NetworkError(`下载 ${what} 失败（已尝试 ${urls.length} 个地址${proxy ? `，代理 ${proxy}` : "，未检测到代理"}）：${last}。可手动安装 ${what} 并加入 PATH 后重试`);
}

/** Release asset for this OS/CPU, or null when Cloudflare publishes none. */
export function assetName(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | null {
	if (platform === "win32") return arch === "x64" ? "cloudflared-windows-amd64.exe" : arch === "ia32" ? "cloudflared-windows-386.exe" : null;
	if (platform === "linux") return arch === "x64" ? "cloudflared-linux-amd64" : arch === "arm64" ? "cloudflared-linux-arm64" : arch === "arm" ? "cloudflared-linux-arm" : null;
	if (platform === "darwin") return arch === "arm64" ? "cloudflared-darwin-arm64.tgz" : arch === "x64" ? "cloudflared-darwin-amd64.tgz" : null;
	return null;
}

/**
 * A Cloudflare "quick tunnel": `cloudflared` dials out to Cloudflare and gets a random
 * https://xxxx.trycloudflare.com address that forwards to a local port. No account, domain,
 * port forwarding or DDNS needed. The binary is downloaded once into the data directory.
 */
export class QuickTunnel {
	private child: ChildProcess | undefined;
	private state: TunnelStatus = { state: "off" };
	private readonly binDir: string;
	private readonly onChange: () => void;
	/** Bumped by start and stop, so a run that was overtaken does not spawn a second cloudflared. */
	private gen = 0;

	constructor(dataDir: string, onChange: () => void = () => {}) {
		this.binDir = join(dataDir, "bin");
		this.onChange = onChange;
	}

	status(): TunnelStatus {
		return { ...this.state, mode: "cloudflare" };
	}

	/** The public hostname while the tunnel is up; the network layer must let it through. */
	host(): string | undefined {
		return this.state.state === "on" && this.state.url ? new URL(this.state.url).hostname : undefined;
	}

	private set(next: TunnelStatus): void {
		this.state = next;
		this.onChange();
	}

	private localBinary(): string {
		return join(this.binDir, process.platform === "win32" ? "cloudflared.exe" : "cloudflared");
	}

	private async findBinary(): Promise<string | null> {
		const local = this.localBinary();
		if (existsSync(local)) return local;
		const probe = await runAsync(process.platform === "win32" ? "where.exe" : "which", ["cloudflared"], { encoding: "utf8", windowsHide: true });
		const hit = probe.status === 0 ? probe.stdout.split(/\r?\n/).find((l) => l.trim()) : undefined;
		return hit ? hit.trim() : null;
	}

	private async download(): Promise<string> {
		const asset = assetName();
		if (!asset) throw new Error(`Cloudflare 没有提供适用于 ${process.platform}/${process.arch} 的 cloudflared，请手动安装后重试`);
		await mkdir(this.binDir, { recursive: true });
		const target = this.localBinary();
		const tmp = `${target}.download`;
		const url = `${RELEASE}/${asset}`;
		const archive = asset.endsWith(".tgz") ? `${tmp}.tgz` : tmp;
		try {
			if (asset.endsWith(".tgz")) {
				await fetchFile(url, archive);
				const x = await runAsync("tar", ["-xzf", archive, "-C", this.binDir], { windowsHide: true });
				await rm(archive, { force: true });
				if (x.status !== 0) throw new Error("解压 cloudflared 失败");
			} else {
				await fetchFile(url, tmp);
				await rename(tmp, target);
			}
			if (process.platform !== "win32") await chmod(target, 0o755);
		} catch (err) {
			await rm(tmp, { force: true });
			throw err;
		}
		return target;
	}

	/** Returns at once; progress shows up through status(). Does nothing when already running. */
	start(port: number): void {
		if (this.state.state !== "off" && this.state.state !== "error") return;
		// Switch state before returning, so the status the caller gets back is never a stale "off" (the UI only polls while busy).
		const gen = ++this.gen;
		this.set({ state: "starting" });
		void this.run(port, gen).catch((err: unknown) => {
			if (gen === this.gen) this.set({ state: "error", error: err instanceof Error ? err.message : String(err), ...(err instanceof NetworkError ? { network: true } : {}) });
		});
	}

	private async run(port: number, gen: number): Promise<void> {
		let bin = await this.findBinary();
		if (!bin) {
			if (gen !== this.gen) return;
			this.set({ state: "downloading" });
			bin = await this.download();
		}
		if (gen !== this.gen) return; // stopped or restarted meanwhile
		this.set({ state: "starting" });
		const child = spawn(bin, ["tunnel", "--url", `http://127.0.0.1:${port}`, "--no-autoupdate"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
		this.child = child;
		let tail = "";
		let pendingUrl: string | undefined;
		const onData = (chunk: Buffer): void => {
			const text = chunk.toString("utf8");
			tail = (tail + text).slice(-2000);
			// cloudflared also logs api.trycloudflare.com; the assigned address is any other match.
			const hit = [...text.matchAll(URL_RE)].find((m) => m[1]?.toLowerCase() !== "api.trycloudflare.com");
			if (hit) pendingUrl = `https://${hit[1]}`;
			// The address is printed several seconds before the tunnel is connected to Cloudflare's edge;
			// opening it earlier fails. Report "on" only once a connection is registered.
			if (pendingUrl && /Registered tunnel connection/i.test(tail) && this.child === child && this.state.state !== "on") this.set({ state: "on", url: pendingUrl });
		};
		child.stdout?.on("data", onData);
		child.stderr?.on("data", onData);
		child.once("error", (err) => {
			if (this.child !== child) return;
			this.child = undefined;
			this.set({ state: "error", error: err.message });
		});
		child.once("exit", (code) => {
			if (this.child !== child) return;
			this.child = undefined;
			if (/status 429|Too Many Requests/i.test(tail)) {
				// Cloudflare rate-limits account-less quick tunnels per IP; retrying at once only prolongs it.
				this.set({ state: "error", error: "Cloudflare 对免账号隧道做了限流（429），当前网络短时间内开启次数过多。请等待 10 到 30 分钟后再试，或换一个网络。", network: true });
				return;
			}
			const reason = tail.split(/\r?\n/).filter(Boolean).slice(-3).join(" | ");
			this.set({ state: "error", error: `cloudflared 已退出（${code ?? "signal"}）${reason ? `：${reason}` : ""}`, network: true });
		});
		setTimeout(() => {
			if (this.child === child && this.state.state === "starting") {
				this.stop();
				this.set({ state: "error", error: "等待 Cloudflare 分配地址超时", network: true });
			}
		}, 90_000).unref();
	}

	stop(): void {
		this.gen++;
		const child = this.child;
		this.child = undefined;
		if (child && child.exitCode === null) {
			if (process.platform === "win32" && child.pid) void runAsync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
			else child.kill("SIGTERM");
		}
		if (this.state.state !== "off") this.set({ state: "off" });
	}
}
