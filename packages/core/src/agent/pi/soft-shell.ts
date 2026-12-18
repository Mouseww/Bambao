// Shell commands that outlive their welcome. PI's bash tool has no default timeout, so a command that never exits
// (a dev server in the foreground, a prompt waiting for input, a hung request) holds the whole turn until the
// 10 minute watchdog. Here such a command is moved to the background instead of being killed: the tool returns
// what it printed so far with a job id, and the model carries on, polling or stopping the job when it wants.
import {
	type BashOperations,
	createBashToolDefinition,
	createLocalBashOperations,
	createLocalPowerShellOperations,
	createPowerShellToolDefinition,
	type InlineExtension,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { PiLog } from "./log.ts";
import { type JobSnapshot, MAX_LIVE_JOBS, type ShellJobs } from "./shell-jobs.ts";

/** No output for this long moves a command to the background. */
export const SOFT_IDLE_MS = 60_000;
/** A command still running after this long moves to the background even if it keeps printing. */
export const SOFT_WALL_MS = 300_000;
const CHECK_MS = 1_000;
/** Most text one poll hands back; the newest part is kept. */
const POLL_CHARS = 30_000;
const MAX_WAIT_SECONDS = 30;

export interface SoftOptions {
	idleMs?: number;
	wallMs?: number;
	checkMs?: number;
}

const seconds = (ms: number) => Math.round(ms / 1000);

/**
 * Wraps a shell backend with the soft timeout. A call with an explicit `timeout` is the model's own contract
 * (it knows the command is slow), so it runs unchanged and is killed at that timeout.
 */
export function softOperations(base: BashOperations, jobs: ShellJobs, log: PiLog, opts: SoftOptions = {}): BashOperations {
	const idleMs = opts.idleMs ?? SOFT_IDLE_MS;
	const wallMs = opts.wallMs ?? SOFT_WALL_MS;
	const checkMs = opts.checkMs ?? CHECK_MS;
	return {
		exec: (command, cwd, o) => {
			if (o.timeout !== undefined) return base.exec(command, cwd, o);
			return new Promise((resolve, reject) => {
				const inner = new AbortController();
				const startedAt = Date.now();
				let lastOutput = startedAt;
				let sink: (data: Buffer) => void = o.onData;
				let detached = false;
				/** After a refused move (too many jobs) the next check waits a full idle window. */
				let skipUntil = 0;
				let job: ReturnType<ShellJobs["add"]>;

				const onAbort = () => inner.abort();
				o.signal?.addEventListener("abort", onAbort, { once: true });
				const timer = setInterval(() => {
					if (detached) return;
					const now = Date.now();
					if (now < skipUntil) return;
					const idle = now - lastOutput >= idleMs;
					if (idle || now - startedAt >= wallMs) detach(idle ? "no output" : "running long", now);
				}, checkMs);
				timer.unref?.();
				const stop = () => {
					clearInterval(timer);
					o.signal?.removeEventListener("abort", onAbort);
				};

				function detach(why: string, now: number): void {
					job = jobs.add(command, () => inner.abort());
					if (!job) {
						// Too many jobs already: keep waiting like before rather than leaking another process.
						skipUntil = now + idleMs;
						log.warn(`shell command ${why} after ${seconds(now - startedAt)}s but ${MAX_LIVE_JOBS} background jobs already run; still waiting: ${command.slice(0, 120)}`);
						return;
					}
					detached = true;
					stop();
					const live = job;
					sink = (d) => live.append(d);
					log.warn(`shell command moved to background as ${live.id} (${why}, ${seconds(now - startedAt)}s): ${command.slice(0, 120)}`);
					const reason = why === "no output" ? `produced no output for ${seconds(idleMs)}s` : `was still running after ${seconds(wallMs)}s`;
					o.onData(
						Buffer.from(
							`\n[This command ${reason}. It is NOT finished and was NOT stopped: it keeps running in the background as ${live.id}. ` +
								`Do not run it again. Call shell_poll {"job":"${live.id}"} to read new output or see whether it exited, or shell_kill {"job":"${live.id}"} to stop it. ` +
								`If you expect a command to be slow, pass an explicit timeout instead.]\n`,
						),
					);
					resolve({ exitCode: 0 });
				}

				base.exec(command, cwd, {
					...o,
					signal: inner.signal,
					onData: (d) => {
						lastOutput = Date.now();
						sink(d);
					},
				}).then(
					(r) => {
						stop();
						if (job) job.finish(r.exitCode ?? 1);
						else resolve(r);
					},
					(err: unknown) => {
						stop();
						if (job) {
							sink(Buffer.from(`\n${err instanceof Error ? err.message : String(err)}\n`));
							job.finish(1);
						} else reject(err);
					},
				);
			});
		},
	};
}

function describeJob(s: JobSnapshot): string {
	const state = s.running ? `running ${seconds(s.elapsedMs)}s` : `exited with code ${s.exitCode ?? "?"} after ${seconds(s.elapsedMs)}s`;
	const head = `${s.id} [${state}] ${s.command}`;
	let out = s.output;
	let note = "";
	if (s.dropped) note += `(${s.dropped} characters of older output were dropped) `;
	if (out.length > POLL_CHARS) {
		note += `(showing the last ${POLL_CHARS} of ${out.length} new characters) `;
		out = out.slice(-POLL_CHARS);
	}
	const body = out.trim() ? out : s.running ? "(no new output)" : "(no new output; the command is over)";
	return `${head}\n${note}${body}`;
}

const GUIDE = "A shell command that prints nothing for 60s, or runs longer than 5 minutes, is moved to the background and returns early with a job id; read it with shell_poll, stop it with shell_kill. Never start a long-running server or watcher in the foreground without `&`/redirects, and pass `timeout` when you know a command is slow.";
const NOTE = " A command with no output for 60s (or running over 5 minutes) is moved to the background and returns early with a job id (see shell_poll / shell_kill); pass `timeout` to opt out.";

/** Replaces the built-in shell tool with the soft-timeout one and adds shell_poll / shell_kill. */
export function shellExtension(cwd: string, jobs: ShellJobs, log: PiLog, opts?: SoftOptions): InlineExtension {
	return {
		name: "bambao:shell",
		factory: (pi) => {
			const bash = createBashToolDefinition(cwd, { operations: softOperations(createLocalBashOperations(), jobs, log, opts) });
			pi.registerTool({ ...bash, description: bash.description + NOTE, promptGuidelines: [...(bash.promptGuidelines ?? []), GUIDE] });
			// PowerShell is an optional tool on Windows: take it over only when this session offers it.
			pi.on("session_start", () => {
				if (!pi.getAllTools().some((t) => t.name === "powershell")) return;
				const ps = createPowerShellToolDefinition(cwd, { operations: softOperations(createLocalPowerShellOperations(), jobs, log, opts) });
				pi.registerTool({ ...ps, description: ps.description + NOTE, promptGuidelines: [...(ps.promptGuidelines ?? []), GUIDE] });
			});

			pi.registerTool({
				name: "shell_poll",
				label: "shell_poll",
				description:
					"Read the new output of a shell command that was moved to the background, and whether it has exited. Without `job` it lists all background jobs. `wait_seconds` (max 30) waits for output or exit before answering.",
				promptSnippet: "shell_poll: read output / status of a background shell job",
				parameters: Type.Object({
					job: Type.Optional(Type.String({ description: "Job id such as job1; omit to list all jobs" })),
					wait_seconds: Type.Optional(Type.Number({ description: "Wait up to this many seconds (0 to 30) for new output or exit" })),
				}),
				annotations: { readOnlyHint: true },
				async execute(_id, params, signal) {
					const reply = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
					if (!params.job) {
						const all = jobs.list();
						if (!all.length) return reply("No background jobs.");
						return reply(all.map((j) => `${j.id} [${j.running ? "running" : `exited ${j.exitCode}`}] ${j.command}`).join("\n"));
					}
					const job = jobs.get(params.job);
					if (!job) return reply(`Unknown job ${params.job}. Call shell_poll without a job to list them.`);
					const wait = Math.min(Math.max(params.wait_seconds ?? 0, 0), MAX_WAIT_SECONDS);
					await job.waitForChange(wait * 1000, signal);
					return reply(describeJob(job.read()));
				},
			});

			pi.registerTool({
				name: "shell_kill",
				label: "shell_kill",
				description: "Stop a shell command that was moved to the background (it and its child processes). Only background jobs of this chat can be stopped.",
				promptSnippet: "shell_kill: stop a background shell job",
				parameters: Type.Object({ job: Type.String({ description: "Job id such as job1" }) }),
				async execute(_id, params) {
					const reply = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
					const job = jobs.get(params.job);
					if (!job) return reply(`Unknown job ${params.job}.`);
					if (!job.running) return reply(`${job.id} had already exited with code ${job.exitCode ?? "?"}.`);
					job.kill();
					await job.waitForChange(3000);
					return reply(`${describeJob(job.read())}\n${job.running ? "Stop requested; it has not exited yet." : "Stopped."}`);
				},
			});
		},
	};
}
