import { createJsonStore, type JsonStore } from "@bambao/plugin-sdk";
import type { UnreadMark } from "@bambao/protocol";

/**
 * Chats whose latest run finished and nobody has looked at since.
 *
 * Memory answers at once (a session list asked right after a run ends must already carry the mark); the file follows,
 * so the marks survive a restart.
 */
export class UnreadStore {
	private readonly store: JsonStore<Record<string, UnreadMark>>;
	private marks: ReadonlyMap<string, UnreadMark> = new Map();

	constructor(file: string) {
		this.store = createJsonStore<Record<string, UnreadMark>>(file, () => ({}));
	}

	async load(): Promise<void> {
		this.marks = new Map(Object.entries(await this.store.read()));
	}

	get(sessionId: string): UnreadMark | undefined {
		return this.marks.get(sessionId);
	}

	ids(): string[] {
		return [...this.marks.keys()];
	}

	/** Sets or (with null) clears one mark. False when nothing changed. */
	set(sessionId: string, mark: UnreadMark | null): boolean {
		if ((this.marks.get(sessionId) ?? null) === mark) return false;
		const others = [...this.marks].filter(([id]) => id !== sessionId);
		this.marks = new Map(mark ? [...others, [sessionId, mark]] : others);
		void this.store
			.update(() => Object.fromEntries(this.marks))
			.catch((err: unknown) => console.warn(`[prometheus] unread marks not saved: ${String(err)}`));
		return true;
	}
}
