// The transcript Bambao kept for an ACP chat (agents differ in what they can replay), split from acp-session.ts.
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ChatMessage } from "@bambao/protocol";

export interface AcpMirror {
	agent: string;
	nativeId: string;
	messages: ChatMessage[];
}

/** Where Bambao keeps the transcript it showed for an ACP chat. */
export function acpMirrorPath(dataDir: string, id: string): string {
	return join(dataDir, "sessions", "acp", `${id.replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
}

/** Writes through a temporary file so a crash never leaves half a transcript. */
export async function writeAcpMirror(dataDir: string, id: string, mirror: AcpMirror): Promise<void> {
	const file = acpMirrorPath(dataDir, id);
	await mkdir(dirname(file), { recursive: true });
	const tmp = `${file}.tmp`;
	await writeFile(tmp, JSON.stringify({ version: 1, ...mirror }), "utf8");
	await rename(tmp, file);
}

/** The saved messages, or undefined when there is no readable copy. */
export async function readAcpMirror(dataDir: string, id: string): Promise<ChatMessage[] | undefined> {
	try {
		const data = JSON.parse(await readFile(acpMirrorPath(dataDir, id), "utf8"));
		return Array.isArray(data?.messages) ? (data.messages as ChatMessage[]) : undefined;
	} catch {
		return undefined;
	}
}

/** Removes the transcript Bambao kept for an ACP chat. */
export async function deleteAcpMirror(dataDir: string, id: string): Promise<void> {
	await rm(acpMirrorPath(dataDir, id), { force: true });
}
