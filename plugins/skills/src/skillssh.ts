// skills.sh public directory. Its search endpoint is undocumented, so every failure here is reported as "unavailable"
// and never takes the rest of the market down. A hit names a GitHub repository and a skill id; the install itself goes
// through the same GitHub download as any other source.
import type { SkillPublicHit } from "@bambao/protocol";

const ENDPOINT = "https://skills.sh/api/search";
const TIMEOUT_MS = 12_000;
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;

export function parseHits(json: unknown): SkillPublicHit[] {
	const list = (json as { skills?: unknown })?.skills;
	if (!Array.isArray(list)) return [];
	const out: SkillPublicHit[] = [];
	for (const e of list) {
		const x = e as Record<string, unknown>;
		if (typeof x.source !== "string" || typeof x.skillId !== "string" || !REPO.test(x.source)) continue;
		out.push({ source: x.source, skillId: x.skillId, name: typeof x.name === "string" ? x.name : x.skillId, installs: typeof x.installs === "number" ? x.installs : 0 });
	}
	return out;
}

export async function searchSkillsSh(query: string): Promise<SkillPublicHit[]> {
	const q = query.trim();
	if (q.length < 2) return [];
	const res = await fetch(`${ENDPOINT}?q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "application/json", "user-agent": "bambao" } });
	if (!res.ok) throw new Error(`skills.sh 暂时不可用（${res.status}）`);
	return parseHits(await res.json()).slice(0, 40);
}
