import { call, useStore } from "./store.ts";

export { editedPaths } from "./editedPaths.ts";

/**
 * Calls the git plugin without toasting failures: the composer and change list poll it in the background,
 * and "not a repo" or "plugin off" are normal states there. Resolves to undefined on any failure.
 */
export async function gitQuiet<T>(workspace: string | undefined, method: string, params: Record<string, unknown> = {}): Promise<T | undefined> {
	const client = useStore.getState().client;
	if (!client || !workspace) return undefined;
	try {
		return (await client.rpc("plugin.call", { plugin: "git", method, params: { workspace, ...params } })) as T;
	} catch {
		return undefined;
	}
}

/** Calls the git plugin and shows its failure as a toast: for actions the user asked for, unlike the quiet background polling above. */
export async function gitCall<T>(workspace: string | undefined, method: string, params: Record<string, unknown> = {}): Promise<T | undefined> {
	if (!workspace) return undefined;
	return call((c) => c.rpc("plugin.call", { plugin: "git", method, params: { workspace, ...params } }) as Promise<T>);
}
