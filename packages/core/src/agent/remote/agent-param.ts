// The id of an agent on another machine is `<kind>` for a built-in and the profile id for a custom one; only a custom
// agent has to be named in `session.create`.
const BUILTIN = new Set(["claude-code", "codex", "opencode", "pi"]);

export function agentParam(agentId: string): string | undefined {
	return BUILTIN.has(agentId) ? undefined : agentId;
}
