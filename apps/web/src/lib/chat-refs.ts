// `#` in the composer: which other chats it offers, and what picking one does to the text.
import { type ReferencedChat, type SessionSummary, splitAttachmentNote, splitReferenceNote } from "@bambao/protocol";

const MAX_OFFERED = 8;

/** The `#query` right before the caret. A space ends it, so markdown headings never open the list for long. */
export function chatTrigger(text: string, caret: number): { query: string; start: number } | null {
	const m = /(^|\s)#([^\s#]*)$/.exec(text.slice(0, caret));
	if (!m) return null;
	const query = m[2] ?? "";
	return { query, start: caret - query.length - 1 };
}

export const chatTitle = (s: Pick<SessionSummary, "name" | "firstMessage">): string => (s.name || s.firstMessage || "").replace(/\s+/g, " ").trim();

/** Other chats of the workspace matching `query`, newest first. */
export function chatCandidates(sessions: readonly SessionSummary[], scope: { workspaceId: string | undefined; currentId: string | undefined; taken: readonly ReferencedChat[] }, query: string): SessionSummary[] {
	const { workspaceId, currentId, taken } = scope;
	if (!workspaceId) return [];
	const q = query.toLowerCase();
	return sessions
		.filter((s) => s.workspaceId === workspaceId && s.id !== currentId && !s.archived && s.messageCount > 0 && !taken.some((c) => c.id === s.id) && chatTitle(s).toLowerCase().includes(q))
		.sort((a, b) => b.modified.localeCompare(a.modified))
		.slice(0, MAX_OFFERED);
}

export const addChats = (list: readonly ReferencedChat[], more: readonly ReferencedChat[]): ReferencedChat[] => [...list, ...more.filter((m) => !list.some((c) => c.id === m.id))];

/** A message put back into the box (withdrawn from the queue, say): its references become chips again. */
export function takeReferences(message: string): { text: string; chats: ReferencedChat[] } {
	const attached = splitAttachmentNote(message);
	const { text, chats } = splitReferenceNote(attached.text);
	if (!chats.length) return { text: message, chats };
	const note = message.slice(attached.text.length);
	return { text: attached.files.length ? `${text}${note}`.replace(/^\n+/, "") : text, chats };
}

/** A sent message without the notes, for one-line displays. */
export const typedText = (message: string): string => {
	const { text, chats } = splitReferenceNote(splitAttachmentNote(message).text);
	return text || chats.map((c) => `#${c.title}`).join(" ") || message;
};
