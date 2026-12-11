// Choice questions waiting for the user (see packages/protocol/src/choice.ts): the server's list, kept current.
//
// Only what the server says is open is shown as a panel. A tool call without a result can also be one from before a
// restart, which nobody waits for any more; answering that would go nowhere.
import { useEffect } from "react";
import { create } from "zustand";
import { CHOICE_PLUGIN, CHOICE_TOPIC, type ChoicePending, type ServerFrame } from "@bambao/protocol";
import type { BambaoClient } from "./client.ts";

export const useChoices = create<{ pending: ChoicePending[] }>(() => ({ pending: [] }));

/** The question the session waits on, if any. */
export function choiceFor(sessionId: string | undefined): ChoicePending | undefined {
	return sessionId ? useChoices.getState().pending.find((p) => p.sessionId === sessionId) : undefined;
}

export function useChoiceFor(sessionId: string | undefined): ChoicePending | undefined {
	return useChoices((s) => (sessionId ? s.pending.find((p) => p.sessionId === sessionId) : undefined));
}

const setPending = (pending: unknown) => useChoices.setState({ pending: Array.isArray(pending) ? (pending as ChoicePending[]) : [] });

/** Keeps the list current while `client` is connected; again after every reconnect. */
export function useChoiceWatch(client: BambaoClient | null): void {
	useEffect(() => {
		if (!client) return;
		let dead = false;
		const off = client.onFrame((f: ServerFrame) => {
			if (f.type === "plugin.event" && f.plugin === CHOICE_PLUGIN && f.topic === CHOICE_TOPIC) setPending(f.data);
		});
		const unwatch = client.watch(CHOICE_PLUGIN, CHOICE_TOPIC);
		const load = () =>
			void (client.rpc("plugin.call", { plugin: CHOICE_PLUGIN, method: "pending" }) as Promise<{ pending?: unknown }>)
				.then((r) => !dead && setPending(r?.pending))
				// The plugin is switched off (or the server predates it): no panels, questions come as text.
				.catch(() => !dead && setPending([]));
		load();
		const offState = client.onState((s) => s === "open" && load());
		return () => {
			dead = true;
			off();
			offState();
			unwatch();
		};
	}, [client]);
}

export type ChoiceSubmit = { answers: { answer: string; other: boolean }[] } | { reply: string };

/** Hands the answer to the waiting tool. False when the question is no longer open (answered elsewhere, stopped). */
export async function submitChoice(client: BambaoClient | null, id: string, submit: ChoiceSubmit): Promise<boolean> {
	if (!client) return false;
	const r = (await client.rpc("plugin.call", { plugin: CHOICE_PLUGIN, method: "answer", params: { id, ...submit } })) as { ok?: boolean } | undefined;
	if (r?.ok) useChoices.setState((s) => ({ pending: s.pending.filter((p) => p.id !== id) }));
	return r?.ok === true;
}
