// A `codex app-server` stand-in (JSON lines over stdio). Like Codex, it writes a thread to disk only with the
// thread's first turn, so a thread that had none cannot be resumed. Its reply echoes the text it was sent.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

if (process.argv.includes("--version")) {
	process.stdout.write("codex-cli 0.0.0-fake\n");
	process.exit(0);
}

const rollouts = join(process.env.CODEX_HOME ?? ".", "fake-rollouts");
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
let turns = 0;

createInterface({ input: process.stdin }).on("line", (line) => {
	const { id, method, params } = JSON.parse(line);
	if (id === undefined) return;
	if (method === "thread/start") return send({ id, result: { thread: { id: `thread-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` } } });
	if (method === "thread/resume") {
		if (existsSync(join(rollouts, params.threadId))) return send({ id, result: {} });
		return send({ id, error: { message: `no rollout found for thread id ${params.threadId}` } });
	}
	if (method === "turn/start") {
		mkdirSync(rollouts, { recursive: true });
		writeFileSync(join(rollouts, params.threadId), "");
		const turnId = `turn-${++turns}`;
		const threadId = params.threadId;
		const text = params.input.filter((i) => i.type === "text").map((i) => i.text).join("\n");
		send({ id, result: { turn: { id: turnId } } });
		send({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
		send({ method: "item/completed", params: { threadId, turnId, item: { type: "agentMessage", id: `msg-${turnId}`, text: `echo: ${text}` } } });
		send({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
		return;
	}
	send({ id, result: {} });
});
