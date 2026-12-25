// Anthropic Messages <-> PI, for another device's models that are not Anthropic gateways (subscription sign-ins,
// OpenAI-format gateways): A turns Claude Code's request into the context `pi.stream` takes and turns the events back
// into Anthropic's reply. Free of the PI packages at run time.
import { createHash, randomUUID } from "node:crypto";
import type { AssistantMessage, ImageContent, Message, TextContent, Tool, ToolCall } from "@earendil-works/pi-ai";
import type { ForwardRequest } from "../agent/relay/gateway-relay.ts";
import { type DeviceModel, deviceModelId, type PiStreamParams, type WireEvent, type WireStreamOptions } from "./pi-wire.ts";

/** Runs `pi.stream` on the device; resolves with its final reply, rejects with the reason as the user should read it. */
export type RunStream = (params: PiStreamParams, onEvent: (event: WireEvent) => void) => Promise<unknown>;

interface Block {
	type: string;
	text?: string;
	id?: string;
	name?: string;
	input?: unknown;
	tool_use_id?: string;
	content?: unknown;
	is_error?: boolean;
	source?: { type?: string; media_type?: string; data?: string };
}

interface MessagesBody {
	messages?: { role?: string; content?: unknown }[];
	system?: unknown;
	tools?: { name?: string; description?: string; input_schema?: unknown }[];
	tool_choice?: { type?: string };
	max_tokens?: number;
	temperature?: number;
	thinking?: { type?: string; budget_tokens?: number };
	output_config?: { effort?: string };
	metadata?: { user_id?: string };
	stream?: boolean;
}

/**
 * A reply as B gave it, kept so the next request of a tool loop hands it back untouched: reasoning signatures and
 * B's own call ids do not survive the trip through Claude Code. After a restart the history is rebuilt from text.
 */
interface Kept {
	reply: AssistantMessage;
	/** The id Claude Code knows -> the call id in `reply`. */
	ids: Map<string, string>;
}

const MAX_KEPT = 500;
const kept = new Map<string, Kept>();

function keep(key: string, value: Kept): void {
	kept.set(key, value);
	if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
}

/** Call ids of other APIs (`call_x|fc_y`) are not ids Anthropic would accept, should the chat move there later. */
const callId = (id: string): string => (/^[\w-]{1,64}$/.test(id) ? id : `toolu_${createHash("sha256").update(id).digest("hex").slice(0, 24)}`);

const blocksOf = (content: unknown): Block[] => (typeof content === "string" ? (content ? [{ type: "text", text: content }] : []) : Array.isArray(content) ? (content as Block[]) : []);

function contentOf(blocks: Block[]): (TextContent | ImageContent)[] {
	return blocks.flatMap((b): (TextContent | ImageContent)[] => {
		if (b.type === "text" && b.text) return [{ type: "text", text: b.text }];
		if (b.type === "image" && b.source?.type === "base64") return [{ type: "image", data: b.source.data ?? "", mimeType: b.source.media_type ?? "image/png" }];
		if (b.type === "document") return [{ type: "text", text: "[a document that this model cannot read]" }];
		return [];
	});
}

const zeroUsage = (): AssistantMessage["usage"] => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });

/** The whole request as PI's transcript: a leading system message with the tools, then the turns. */
export function toPiMessages(body: MessagesBody, modelKey: string): Message[] {
	const out: Message[] = [];
	const system = blocksOf(body.system).map((b) => b.text ?? "").filter(Boolean).join("\n\n");
	// Server tools (web search) have no schema and only Anthropic can run them.
	const tools = (body.tools ?? []).flatMap((t): Tool[] => (t.name && t.input_schema ? [{ name: t.name, description: t.description ?? "", parameters: t.input_schema as object }] : []));
	if (system || tools.length) out.push({ role: "system", content: system, ...(tools.length ? { toolsAdded: tools } : {}), timestamp: 0 });

	// Claude Code may send one reply as several assistant messages in a row.
	const turns: { role: string; blocks: Block[] }[] = [];
	for (const m of body.messages ?? []) {
		const role = m.role === "assistant" ? "assistant" : "user";
		const last = turns.at(-1);
		if (last?.role === role && role === "assistant") last.blocks.push(...blocksOf(m.content));
		else turns.push({ role, blocks: blocksOf(m.content) });
	}

	const names = new Map<string, string>();
	const originals = new Map<string, string>();
	turns.forEach(({ role, blocks }, i) => {
		const timestamp = i + 1;
		if (role === "assistant") {
			const calls = blocks.filter((b) => b.type === "tool_use" && b.id);
			for (const c of calls) names.set(c.id!, c.name ?? "");
			const known = calls.map((c) => kept.get(`${modelKey}|${c.id}`)).find(Boolean);
			if (known) {
				for (const [id, original] of known.ids) originals.set(id, original);
				out.push(known.reply);
				return;
			}
			const content = [
				...blocks.flatMap((b): TextContent[] => (b.type === "text" && b.text ? [{ type: "text", text: b.text }] : [])),
				...calls.map((c): ToolCall => ({ type: "toolCall", id: c.id!, name: c.name ?? "", arguments: (c.input ?? {}) as ToolCall["arguments"] })),
			];
			// Marked as another model's, so PI drops what only that model could take back.
			if (content.length) out.push({ role: "assistant", content, api: "anthropic-messages", provider: "claude-code", model: "claude-code", usage: zeroUsage(), stopReason: calls.length ? "toolUse" : "stop", timestamp });
			return;
		}
		for (const r of blocks.filter((b) => b.type === "tool_result")) {
			const id = r.tool_use_id ?? "";
			out.push({ role: "toolResult", toolCallId: originals.get(id) ?? id, toolName: names.get(id) ?? "", content: contentOf(blocksOf(r.content)), isError: r.is_error === true, timestamp });
		}
		const content = contentOf(blocks);
		if (content.length) out.push({ role: "user", content, timestamp });
	});
	return out;
}

const LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
type Level = (typeof LEVELS)[number];

/** The thinking level Claude Code asked for, as one the model has. */
function reasoningOf(body: MessagesBody, model: DeviceModel): Level | undefined {
	if (!model.reasoning || !body.thinking || body.thinking.type === "disabled") return undefined;
	const budget = body.thinking.budget_tokens ?? 0;
	const effort = body.output_config?.effort;
	const wanted: Level = (LEVELS as readonly string[]).includes(effort ?? "") ? (effort as Level) : !budget ? "medium" : budget <= 4096 ? "low" : budget <= 16_000 ? "medium" : "high";
	const has = LEVELS.filter((l) => model.thinkingLevels.includes(l));
	return has.filter((l) => LEVELS.indexOf(l) <= LEVELS.indexOf(wanted)).at(-1) ?? has[0];
}

function optionsOf(body: MessagesBody, model: DeviceModel): WireStreamOptions {
	const reasoning = reasoningOf(body, model);
	const user = body.metadata?.user_id;
	return {
		...(body.max_tokens ? { maxTokens: body.max_tokens } : {}),
		...(reasoning ? { reasoning } : {}),
		...(!reasoning && body.temperature !== undefined ? { temperature: body.temperature } : {}),
		...(body.tool_choice?.type === "none" ? { toolChoice: "none" as const } : {}),
		// Keeps the provider's prompt cache together for one chat.
		...(user ? { sessionId: createHash("sha256").update(user).digest("hex") } : {}),
	};
}

const usageOf = (u: AssistantMessage["usage"]) => ({ input_tokens: u.input, output_tokens: u.output, cache_read_input_tokens: u.cacheRead, cache_creation_input_tokens: u.cacheWrite });

/** Answers one Messages request with the device's model. Thinking is not passed on: its signature would not be Anthropic's. */
export async function bridgeMessages(model: DeviceModel, device: string, request: ForwardRequest, run: RunStream): Promise<void> {
	const body = JSON.parse(request.body) as MessagesBody;
	const json = (status: number, value: unknown): void => {
		request.onHead(status, "application/json");
		request.onData(JSON.stringify(value));
	};
	// Only an estimate is possible: no provider-neutral counter.
	if (request.path.startsWith("/v1/messages/count_tokens")) return json(200, { input_tokens: Math.ceil(request.body.length / 4) });

	const modelKey = `${device}|${deviceModelId(model)}`;
	const id = `msg_${randomUUID().replaceAll("-", "")}`;
	const stream = body.stream === true;
	const sse = (type: string, data: object): void => request.onData(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
	const head = { id, type: "message", role: "assistant", model: deviceModelId(model), stop_sequence: null };
	let started = false;
	let index = 0;
	let open = false;
	let spoke = false;
	const start = (): void => {
		if (started) return;
		started = true;
		request.onHead(200, "text/event-stream");
		sse("message_start", { message: { ...head, content: [], stop_reason: null, usage: { input_tokens: 0, output_tokens: 0 } } });
	};
	const text = (delta: string): void => {
		if (!delta) return;
		start();
		if (!open) sse("content_block_start", { index, content_block: { type: "text", text: "" } });
		open = spoke = true;
		sse("content_block_delta", { index, delta: { type: "text_delta", text: delta } });
	};
	const close = (): void => {
		if (!open) return;
		open = false;
		sse("content_block_stop", { index: index++ });
	};
	const onEvent = (e: WireEvent): void => {
		if (!stream) return;
		if (e.type === "start") start();
		else if (e.type === "keepalive" && started) sse("ping", {});
		else if (e.type === "text_delta") text(e.delta);
		else if (e.type === "text_end") close();
	};

	const params: PiStreamParams = { provider: model.provider, id: model.id, messages: toPiMessages(body, modelKey), options: optionsOf(body, model) };
	let reply: AssistantMessage;
	try {
		reply = (await run(params, onEvent)) as AssistantMessage;
		if (!reply || !Array.isArray(reply.content)) throw new Error("The device sent no reply");
		if (reply.stopReason === "error" || reply.stopReason === "aborted") throw new Error(reply.errorMessage || "The model request failed");
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		// Claude Code compacts the chat when it reads this, whatever words the provider used.
		const tooLong = /prompt is too long|context.?(length|window)|too many tokens/i.test(message);
		const error = { type: tooLong ? "invalid_request_error" : "api_error", message: tooLong ? `prompt is too long: ${message}` : message };
		if (started) return sse("error", { error });
		return json(tooLong ? 400 : 502, { type: "error", error });
	}

	const calls = reply.content.flatMap((c) => (c.type === "toolCall" ? [c] : []));
	const uses = calls.map((c) => ({ type: "tool_use" as const, id: callId(c.id), name: c.name, input: c.arguments }));
	const value: Kept = { reply, ids: new Map(calls.map((c) => [callId(c.id), c.id])) };
	for (const u of uses) keep(`${modelKey}|${u.id}`, value);
	const stopReason = uses.length ? "tool_use" : reply.stopReason === "length" ? "max_tokens" : "end_turn";
	const texts = reply.content.flatMap((c) => (c.type === "text" && c.text ? [{ type: "text" as const, text: c.text }] : []));
	if (!stream) return json(200, { ...head, content: [...texts, ...uses], stop_reason: stopReason, usage: usageOf(reply.usage) });

	start();
	// A provider that answers in one piece sends no deltas.
	if (!spoke) for (const t of texts) (text(t.text), close());
	close();
	for (const u of uses) {
		sse("content_block_start", { index, content_block: { ...u, input: {} } });
		sse("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(u.input) } });
		sse("content_block_stop", { index: index++ });
	}
	sse("message_delta", { delta: { stop_reason: stopReason, stop_sequence: null }, usage: usageOf(reply.usage) });
	sse("message_stop", {});
}
