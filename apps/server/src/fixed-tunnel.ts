import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TunnelStatus } from "@bambao/protocol";
import { bambaoDownloadBase, withMirrors } from "./mirrors.ts";
import { fetchFile, NetworkError, runAsync } from "./tunnel.ts";

const FRP_VERSION = "0.61.1";
const FRP_RELEASE = `https://github.com/fatedier/frp/releases/download/v${FRP_VERSION}`;

/** SHA-256 of each frp release archive, from the official frp_sha256_checksums.txt. Update together with FRP_VERSION. */
export const FRP_SHA256: Readonly<Record<string, string>> = {
	"frp_0.61.1_darwin_amd64.tar.gz": "403a0ee5e92f083a863d984b7af1e9d70ba2aaa28e87f42f1fe085adf76b8491",
	"frp_0.61.1_darwin_arm64.tar.gz": "3e65f13a17a284bd6013e6bb6856bc2720074cea6094cc446c1f4c3932154c2d",
	"frp_0.61.1_linux_amd64.tar.gz": "bff260b68ca7b1461182a46c4f34e9709ba32764eed30a15dd94ac97f50a2c40",
	"frp_0.61.1_linux_arm64.tar.gz": "af6366f2b43920ebfe6235dba6060770399ed1fb18601e5818552bd46a7621f8",
	"frp_0.61.1_windows_amd64.zip": "e0094cd0baf03d5ff9ce9739199406871ad8788cf51e766f00ad3a9e7a836f3a",
	"frp_0.61.1_windows_arm64.zip": "099914b6f66b1d983a9402e3a9a116bccc683c877f6dbfbbb5c0f171b584675f",
};

/** What Center's GET /api/v1/tunnel/config says, plus the account's tunnel token. */
export interface FixedTunnelConfig {
	serverAddr: string;
	serverPort: number;
	subdomain: string;
	host: string;
	token: string;
}

/** frp release archive for this OS/CPU, or null when frp publishes none. */
export function frpAsset(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | null {
	const cpu = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : arch === "ia32" ? "386" : arch === "arm" ? "arm" : null;
	const os = platform === "win32" ? "windows" : platform === "linux" ? "linux" : platform === "darwin" ? "darwin" : null;
	if (!cpu || !os) return null;
	if (os === "darwin" && cpu !== "amd64" && cpu !== "arm64") return null;
	return `frp_${FRP_VERSION}_${os}_${cpu}.${os === "windows" ? "zip" : "tar.gz"}`;
}

const q = (v: string): string => JSON.stringify(v);

/** The frpc.toml for one http proxy on the account's subdomain, forwarding to the local Bambao port. */
export function frpcConfig(c: FixedTunnelConfig, localPort: number): string {
	return [
		`serverAddr = ${q(c.serverAddr)}`,
		`serverPort = ${c.serverPort}`,
		`metadatas.token = ${q(c.token)}`,
		"loginFailExit = true",
		"",
		"[[proxies]]",
		`name = ${q(`bambao-${c.subdomain}`)}`,
		'type = "http"',
		'localIP = "127.0.0.1"',
		`localPort = ${localPort}`,
		`subdomain = ${q(c.subdomain)}`,
		"",
	].join("\n");
}

/**
 * The Bambao fixed address: `frpc` connects to the Center's frps and serves `<subdomain>.<base domain>`,
 * which stays the same across restarts. Same surface as QuickTunnel, so the network layer treats both alike.
 */
export class FixedTunnel {
	private child: ChildProcess | undefined;
	private state: TunnelStatus = { state: "off", mode: "bambao" };
	private readonly binDir: string;
	private readonly dataDir: string;
	private readonly onChange: () => void;
	private readonly resolve: () => Promise<FixedTunnelConfig>;
	private gen = 0;

	constructor(dataDir: string, resolve: () => Promise<FixedTunnelConfig>, onChange: () => void = () => {}) {
		this.dataDir = dataDir;
		this.binDir = join(dataDir, "bin");
		this.resolve = resolve;
		this.onChange = onChange;
	}

	status(): TunnelStatus {
		return { ...this.state };
	}

	host(): string | undefined {
		return this.state.state === "on" && this.state.url ? new URL(this.state.url).hostname : undefined;
	}

	private set(next: TunnelStatus): void {
		this.state = { ...next, mode: "bambao" };
		this.onChange();
	}

	private get exe(): string {
		return process.platform === "win32" ? "frpc.exe" : "frpc";
	}

	private async findBinary(): Promise<string | null> {
		const local = join(this.binDir, this.exe);
		if (existsSync(local)) return local;
		const probe = await runAsync(process.platform === "win32" ? "where.exe" : "which", ["frpc"], { encoding: "utf8", windowsHide: true });
		const hit = probe.status === 0 ? probe.stdout.split(/\r?\n/).find((l) => l.trim()) : undefined;
		return hit ? hit.trim() : null;
	}

	private async download(): Promise<string> {
		const asset = frpAsset();
		if (!asset) throw new Error(`frp 没有提供适用于 ${process.platform}/${process.arch} 的版本，请手动安装 frpc 后重试`);
		await mkdir(this.binDir, { recursive: true });
		const archive = join(this.binDir, asset);
		const work = join(this.binDir, "frp-extract");
		const target = join(this.binDir, this.exe);
		try {
			// Bambao's own server first (reachable from mainland China), then GitHub, then GitHub mirrors.
			await fetchFile([`${bambaoDownloadBase()}/frp/v${FRP_VERSION}/${asset}`, ...withMirrors(`${FRP_RELEASE}/${asset}`)], archive, "frpc", FRP_SHA256[asset]);
			await rm(work, { recursive: true, force: true });
			await mkdir(work, { recursive: true });
			// bsdtar (Windows 10+, macOS) reads zip and tar.gz; GNU tar reads tar.gz.
			if ((await runAsync("tar", ["-xf", archive, "-C", work], { windowsHide: true })).status !== 0) throw new Error("解压 frpc 失败");
			const dir = (await readdir(work)).find((d) => existsSync(join(work, d, this.exe)));
			if (!dir) throw new Error("压缩包里没有 frpc");
			await rename(join(work, dir, this.exe), target);
			if (process.platform !== "win32") await chmod(target, 0o755);
			// The file may have come through a third-party mirror: refuse anything that is not the frpc we asked for.
			// First run on Windows can be slow (antivirus scan), so allow more time and retry once.
			let ver = await runAsync(target, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
			if (ver.status !== 0) ver = await runAsync(target, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
			const got = `${ver.stdout ?? ""}${ver.stderr ?? ""}`.trim().replace(/^v/i, "");
			if (ver.status !== 0 || !got.split(/\s+/).includes(FRP_VERSION)) {
				await rm(target, { force: true });
				const why = ver.error ? ver.error.message : `退出码 ${String(ver.status)}，输出「${got.slice(0, 80)}」`;
				throw new NetworkError(`下载的 frpc 校验失败（版本不符：${why}），已丢弃。请重试或手动安装 frpc 并加入 PATH`);
			}
		} finally {
			await rm(archive, { force: true });
			await rm(work, { recursive: true, force: true });
		}
		return target;
	}

	/** Returns at once; progress shows up through status(). */
	start(port: number): void {
		if (this.state.state !== "off" && this.state.state !== "error") return;
		const gen = ++this.gen;
		this.set({ state: "starting" });
		void this.run(port, gen).catch((err: unknown) => {
			if (gen === this.gen) this.set({ state: "error", error: err instanceof Error ? err.message : String(err), ...(err instanceof NetworkError ? { network: true } : {}) });
		});
	}

	private get configFile(): string {
		return join(this.dataDir, "frpc.toml");
	}

	private async run(port: number, gen: number): Promise<void> {
		const cfg = await this.resolve();
		if (gen !== this.gen) return;
		let bin = await this.findBinary();
		if (!bin) {
			this.set({ state: "downloading" });
			bin = await this.download();
			if (gen !== this.gen) return;
			this.set({ state: "starting" });
		}
		// Holds the token, so owner-only, and removed as soon as frpc stops.
		await writeFile(this.configFile, frpcConfig(cfg, port), { mode: 0o600 });
		if (gen !== this.gen) return void (await rm(this.configFile, { force: true }));
		const child = spawn(bin, ["-c", this.configFile], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
		this.child = child;
		let tail = "";
		const onData = (chunk: Buffer): void => {
			tail = (tail + chunk.toString("utf8")).slice(-2000);
			if (this.child === child && this.state.state !== "on" && /start proxy success/i.test(tail)) this.set({ state: "on", url: `https://${cfg.host}` });
		};
		child.stdout?.on("data", onData);
		child.stderr?.on("data", onData);
		child.once("error", (err) => {
			if (this.child !== child) return;
			this.child = undefined;
			void rm(this.configFile, { force: true });
			this.set({ state: "error", error: err.message });
		});
		child.once("exit", (code) => {
			if (this.child !== child) return;
			this.child = undefined;
			void rm(this.configFile, { force: true });
			const reason = tail.split(/\r?\n/).filter(Boolean).slice(-3).join(" | ");
			this.set({ state: "error", error: `frpc 已退出（${code ?? "signal"}）${reason ? `：${reason}` : ""}`, network: true });
		});
		setTimeout(() => {
			if (this.child === child && this.state.state === "starting") {
				this.stop();
				this.set({ state: "error", error: "连接 Bambao 公网服务超时", network: true });
			}
		}, 60_000).unref();
	}

	stop(): void {
		this.gen++;
		const child = this.child;
		this.child = undefined;
		if (child && child.exitCode === null) {
			if (process.platform === "win32" && child.pid) void runAsync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
			else child.kill("SIGTERM");
		}
		void rm(this.configFile, { force: true });
		if (this.state.state !== "off") this.set({ state: "off" });
	}
}
