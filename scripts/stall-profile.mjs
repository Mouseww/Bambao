// Names what freezes the server. Preload it when starting from source:
//   cd apps/server && node --import ../../scripts/stall-profile.mjs src/main.ts
// Every time the event loop stalls, the functions that were running are logged to the console (and so to the error log
// in Settings), next to the usual "主线程卡顿" line.
import { Session } from "node:inspector/promises";

const TICK_MS = 500;
const STALL_MS = 1500;
/** The profile is restarted this often so it never holds more than a short window of samples. */
const ROTATE_MS = 30_000;
const SAMPLE_US = 10_000;
const TOP = 6;
const FRAMES = 5;

const where = ({ functionName, url, lineNumber }) => `${functionName || "(匿名)"}${url ? ` ${url.split(/[/\\]/).slice(-3).join("/")}:${lineNumber + 1}` : ""}`;

/** The heaviest call stacks among the samples of the last `windowMs`, and how much of that time was spent idle. */
function summarize(profile, windowMs) {
	const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
	const parent = new Map();
	for (const n of profile.nodes) for (const child of n.children ?? []) parent.set(child, n.id);
	const from = profile.endTime - windowMs * 1000;
	const stacks = new Map();
	let at = profile.startTime;
	let idle = 0;
	profile.samples.forEach((id, i) => {
		const took = profile.timeDeltas[i] / 1000;
		at += profile.timeDeltas[i];
		if (at < from) return;
		if (nodes.get(id).callFrame.functionName === "(idle)") {
			idle += took;
			return;
		}
		const frames = [];
		for (let node = id; node !== undefined && frames.length < FRAMES; node = parent.get(node)) {
			const frame = nodes.get(node).callFrame;
			if (frame.functionName !== "(root)") frames.push(where(frame));
		}
		const key = frames.join(" ← ");
		stacks.set(key, (stacks.get(key) ?? 0) + took);
	});
	const top = [...stacks].sort((a, b) => b[1] - a[1]).slice(0, TOP);
	return { idle, lines: top.map(([stack, ms]) => `  ${Math.round(ms)}ms ${stack}`) };
}

const session = new Session();
session.connect();
await session.post("Profiler.enable");
await session.post("Profiler.setSamplingInterval", { interval: SAMPLE_US });
await session.post("Profiler.start");

let last = Date.now();
let started = last;
let busy = false;
setInterval(async () => {
	const now = Date.now();
	const stall = now - last - TICK_MS;
	last = now;
	if (busy || (stall < STALL_MS && now - started < ROTATE_MS)) return;
	busy = true;
	try {
		const { profile } = await session.post("Profiler.stop");
		await session.post("Profiler.start");
		started = Date.now();
		if (stall < STALL_MS) return;
		const { idle, lines } = summarize(profile, stall + TICK_MS);
		const note = idle > stall / 2 ? "（大部分时间进程没在执行代码：电脑睡眠或内存换页）" : "";
		console.error(`[prometheus] 卡顿定位 ${Math.round(stall)}ms${note}\n${lines.join("\n")}`);
	} catch (err) {
		console.error("[prometheus] 卡顿定位失败", err);
	} finally {
		busy = false;
	}
}, TICK_MS).unref();
