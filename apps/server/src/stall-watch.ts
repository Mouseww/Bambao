// A stalled main thread (heavy synchronous work) shows up on clients as a dropped or unresponsive link; say so in the log,
// with how long and what was running. A side thread watches a heartbeat and takes the call stack only while the beat is
// missing, so a healthy server pays nothing for it (a sampling profiler would: restarting it freezes a large heap).
import { Worker } from "node:worker_threads";

const BEAT_MS = 500;
const TICK_MS = 1_000;
const STALL_LOG_MS = 2_000;
/** Lets what the side thread sent during a stall arrive before the stall is written down. */
const SETTLE_MS = 200;

/** Runs on its own thread, the only kind of code that still runs while the main thread is stuck. Plain CommonJS: it is evaluated as is. */
const SIDE_THREAD = `
const { parentPort, workerData } = require("node:worker_threads");
const { Session } = require("node:inspector");
const { writeSync } = require("node:fs");
const SILENT_MS = 1500, AGAIN_MS = 1000, MAX_SAMPLES = 5, FRAMES = 6, HUNG_MS = 60000;
const beat = new Int32Array(workerData);
let seen = -1, since = 0, next = 0, taken = 0, busy = false, told = false, stack = "", session;
const describe = (f) => (f.functionName || "(匿名)") + (f.url ? " " + f.url.split("/").slice(-3).join("/") + ":" + (f.location.lineNumber + 1) : "");
const post = (method) => new Promise((ok, no) => session.post(method, (err) => (err ? no(err) : ok())));
async function sample() {
	busy = true;
	try {
		if (!session) {
			session = new Session();
			session.connectToMainThread();
			session.on("Debugger.paused", ({ params }) => {
				session.post("Debugger.resume");
				// A stall with nothing running (a sleeping computer) pauses at whatever comes next: our own heartbeat says nothing.
				if (params.callFrames[0]?.functionName !== "stallBeat") parentPort.postMessage((stack = params.callFrames.slice(0, FRAMES).map(describe).join(" ← ")));
			});
			await post("Debugger.enable");
		}
		await post("Debugger.pause");
		taken++;
		next = Date.now() + AGAIN_MS;
	} catch {
		// The stall is still logged, just without a stack.
	}
	busy = false;
}
setInterval(() => {
	const n = Atomics.load(beat, 0);
	if (n !== seen) {
		// Connected only while stuck: an attached debugger would also hold up the process on exit.
		session?.disconnect();
		session = undefined;
		seen = n;
		since = Date.now();
		next = taken = 0;
		busy = told = false;
		stack = "";
	} else if (!told && Date.now() - since >= HUNG_MS) {
		// It may never come back to write its log. The desktop app keeps the last lines of stderr and logs them after the restart.
		told = true;
		try { writeSync(2, "[prometheus] 主线程已卡住 " + HUNG_MS / 1000 + " 秒" + (stack && "，正在执行：" + stack) + "\\n"); } catch {}
	} else if (!busy && taken < MAX_SAMPLES && Date.now() - since >= SILENT_MS && Date.now() >= next) void sample();
}, 250);
`;

/** The distinct stacks seen, the most frequent first. */
function summary(stacks: readonly string[]): string {
	const counts = new Map<string, number>();
	for (const stack of stacks) counts.set(stack, (counts.get(stack) ?? 0) + 1);
	return [...counts].sort((a, b) => b[1] - a[1]).map(([stack, n]) => `\n  当时在执行${n > 1 ? `（${n} 次）` : ""}：${stack}`).join("");
}

/** Starts watching; the returned function stops it. */
export function watchStalls(log: (message: string) => void = (message) => console.error(message)): () => void {
	const beat = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
	let stacks: string[] = [];
	let side: Worker | undefined;
	try {
		// No inherited start flags: `--input-type=module` would have the CommonJS above read as a module and fail.
		side = new Worker(SIDE_THREAD, { eval: true, workerData: beat.buffer, execArgv: [] });
		side.on("message", (stack: string) => stacks.push(stack));
		// A Node build without the inspector: the stall is still logged, just without a stack.
		side.on("error", (err) => {
			side = undefined;
			log(`[prometheus] 卡顿定位不可用：${String(err)}`);
		});
		side.unref();
	} catch {
		side = undefined;
	}
	const beating = setInterval(function stallBeat() {
		Atomics.add(beat, 0, 1);
	}, BEAT_MS);
	let last = Date.now();
	const ticking = setInterval(() => {
		const now = Date.now();
		const stall = now - last - TICK_MS;
		last = now;
		if (stall < STALL_LOG_MS) {
			stacks = [];
			return;
		}
		setTimeout(() => {
			log(`[prometheus] 主线程卡顿 ${stall}ms（此期间所有连接无响应）${summary(stacks)}`);
			stacks = [];
		}, SETTLE_MS).unref();
	}, TICK_MS);
	beating.unref();
	ticking.unref();
	return () => {
		clearInterval(beating);
		clearInterval(ticking);
		void side?.terminate();
	};
}
