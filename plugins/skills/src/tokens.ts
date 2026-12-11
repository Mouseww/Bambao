// A rough token count for the "how much context does this skill cost" badge. Not a tokenizer: CJK characters are about
// one token each, everything else about four characters per token. Good enough to compare skills and to warn on a pile.
const CJK = /[　-鿿＀-￯]/g;

export function estimateTokens(text: string): number {
	if (!text) return 0;
	const cjk = text.match(CJK)?.length ?? 0;
	return cjk + Math.ceil((text.length - cjk) / 4);
}

/** Splits a SKILL.md into the part that always rides in the prompt (name + description) and the body read on demand. */
export function skillTokens(content: string, name: string, description: string): { descTokens: number; bodyTokens: number } {
	const body = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
	return { descTokens: estimateTokens(`${name} ${description}`), bodyTokens: estimateTokens(body) };
}
