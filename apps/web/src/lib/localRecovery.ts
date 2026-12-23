// Brings the desktop app's own server back after it died (crash, killed, out of memory): reconnecting alone never helps then,
// somebody has to start it again. The new one normally takes over the old address, but may have to use another port.
import type { BackendTarget } from "./client.ts";

/** What the app is doing about a dead local backend: nothing, restarting it, or having failed to. */
export type Recovery = { state: "idle" | "restarting" } | { state: "failed"; error: string };

export const RECOVERY_CHECK_MS = 5_000;

export interface LocalRecoveryDeps {
	/** Whether the server process still runs; a running one is never restarted, however long it stays silent. */
	alive(): Promise<boolean>;
	/** Starts a fresh server and resolves with its address. */
	restart(): Promise<BackendTarget>;
	onState(recovery: Recovery): void;
	onTarget(target: BackendTarget): void;
}

/**
 * Runs until it has a new address; call the returned function once it is connected or uses another server.
 * It must not be stopped and started with every reconnect attempt: a restart that outlived one attempt then lost its result, and the
 * page kept dialing the old port for good while the new server ran unused.
 */
export function watchLocalBackend(deps: LocalRecoveryDeps): () => void {
	let stopped = false;
	let busy = false;
	const check = async (): Promise<void> => {
		if (busy) return;
		busy = true;
		try {
			if ((await deps.alive()) || stopped) return;
			deps.onState({ state: "restarting" });
			const target = await deps.restart();
			if (stopped) return;
			stop();
			deps.onTarget(target);
		} catch (err) {
			if (!stopped) deps.onState({ state: "failed", error: err instanceof Error ? err.message : String(err) });
		} finally {
			busy = false;
		}
	};
	const timer = setInterval(() => void check(), RECOVERY_CHECK_MS);
	const stop = (): void => {
		stopped = true;
		clearInterval(timer);
	};
	return stop;
}
