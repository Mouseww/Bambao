import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { WebSocket } from "ws";

const entry = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const TOKEN = "restart-test-token-0123456789";
const home = mkdtempSync(join(tmpdir(), "bambao-restart-"));
let child: ChildProcess | undefined;

/** Starts the server the way the desktop shell does and resolves with its port. */
function start(preferred?: number, lastExit = ""): Promise<number> {
	const env = { ...process.env, BAMBAO_HOST: "127.0.0.1", BAMBAO_PORT: "0", BAMBAO_TOKEN: TOKEN, BAMBAO_HOME: home, BAMBAO_CWD: home, BAMBAO_PREFERRED_PORT: preferred ? String(preferred) : "", BAMBAO_LAST_EXIT: lastExit };
	const proc = spawn(process.execPath, [entry], { env, stdio: ["pipe", "pipe", "ignore"] });
	child = proc;
	return new Promise((resolve, reject) => {
		let out = "";
		proc.stdout.on("data", (chunk) => {
			out += chunk;
			const port = /BAMBAO_READY (\d+)/.exec(out)?.[1];
			if (port) resolve(Number(port));
		});
		proc.once("exit", (code) => reject(new Error(`server exited with ${code}`)));
	});
}

async function kill(): Promise<void> {
	const proc = child;
	child = undefined;
	if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
	const gone = once(proc, "exit");
	proc.kill("SIGKILL");
	await gone;
}

/** Signs in with the token; resolves with the open socket. */
function signIn(port: number): Promise<WebSocket> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
		ws.on("error", reject);
		ws.on("message", (raw) => {
			const frame = JSON.parse(String(raw)) as { type: string };
			if (frame.type === "hello") ws.send(JSON.stringify({ type: "auth", token: TOKEN }));
			if (frame.type === "auth_ok") resolve(ws);
		});
	});
}

afterEach(kill);

it("comes back at the same address after being killed with a client connected", async () => {
	const first = await start();
	const ws = await signIn(first);
	ws.removeAllListeners("error").on("error", () => {});
	await kill();
	expect(await start(first)).toBe(first);
	(await signIn(first)).close();
}, 60_000);

it("writes down how the previous server died", async () => {
	await start(undefined, "exit code: 134\nFATAL ERROR: Reached heap limit");
	await expect.poll(() => readFileSync(join(home, "plugin-data", "logs", "errors.jsonl"), "utf8"), { timeout: 5_000 }).toContain("FATAL ERROR: Reached heap limit");
}, 60_000);

it("takes another port when a different program holds the old one", async () => {
	const other = createServer().listen(0, "127.0.0.1");
	await once(other, "listening");
	const held = (other.address() as { port: number }).port;
	const port = await start(held);
	expect(port).not.toBe(held);
	(await signIn(port)).close();
	other.close();
	await kill();
	rmSync(home, { recursive: true, force: true });
}, 60_000);
