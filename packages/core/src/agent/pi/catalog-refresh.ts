// Keeps the model lists current. PI ships a list with each release and overlays newer ones (the pi.dev catalog, and
// for some vendors the account's own list) only when it is asked to, which an in-process host has to do itself.
// Without this a new model showed up only after the next sign-in or PI upgrade.

/** PI skips a catalog it checked less than 4 hours ago, so asking hourly costs nothing and is never far behind. */
const CHECK_INTERVAL_MS = 60 * 60_000;
const TIMEOUT_MS = 30_000;

/** The slice of PI's ModelRuntime this needs. */
export interface CatalogRuntime {
	refresh(options: { signal: AbortSignal; force?: boolean }): Promise<{ errors: ReadonlyMap<string, Error> }>;
	getAvailable(): Promise<readonly { provider: string; id: string }[]>;
}

async function listed(runtime: CatalogRuntime): Promise<string> {
	return (await runtime.getAvailable()).map((m) => `${m.provider}/${m.id}`).sort().join("\n");
}

async function refreshOnce(runtime: CatalogRuntime, onChange: () => void, force: boolean): Promise<void> {
	try {
		const before = await listed(runtime);
		const { errors } = await runtime.refresh({ signal: AbortSignal.timeout(TIMEOUT_MS), ...(force ? { force } : {}) });
		for (const [provider, error] of errors) console.warn(`[prometheus] could not update the ${provider} model list: ${error.message}`);
		if ((await listed(runtime)) !== before) onChange();
	} catch (err) {
		console.warn(`[prometheus] could not update the model lists: ${err instanceof Error ? err.message : err}`);
	}
}

/**
 * Checks for new models now (forced, so a restart always gets the latest) and then periodically. `onChange` runs when
 * the models on offer changed. Returns a function that stops the checks.
 */
export function keepCatalogFresh(runtime: CatalogRuntime, onChange: () => void, intervalMs = CHECK_INTERVAL_MS): () => void {
	void refreshOnce(runtime, onChange, true);
	const timer = setInterval(() => void refreshOnce(runtime, onChange, false), intervalMs);
	timer.unref?.();
	return () => clearInterval(timer);
}
