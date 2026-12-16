// How 隐私面罩 feeds the launch policy (docs/runtime-parity-impl-plan.md 2.V). Pure helpers used by the plugin entry.
import type { VeilPolicy } from "@bambao/plugin-sdk";
import type { VeilConfig } from "./config.ts";
import type { RelayStatus } from "./proxy/relay.ts";

/**
 * The relay runs for the exit proxy and also whenever redaction is on, because external runtimes reach their
 * upstream through its `/__veil/<key>` routes. It honours the configured exit proxy either way.
 */
export function relayWanted(cfg: Pick<VeilConfig, "relay" | "redaction">): boolean {
	return cfg.relay || cfg.redaction;
}

/** The launch-policy veil: redaction state plus the relay address while it is listening. */
export function veilPolicy(redaction: boolean, status: Pick<RelayStatus, "running" | "baseUrl">): VeilPolicy {
	return { enabled: redaction, relayBaseUrl: status.running ? status.baseUrl : null };
}
