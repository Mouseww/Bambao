/** Appended to every ask so she ends a question with tap-able answers instead of leaving the user to type them. */
export const CHOICES_INSTRUCTION =
	"\n\n（回复格式：如果你的回复以向用户提问、让用户选下一步作结，请在全文最后另起一行附上 2 到 4 个简短的可选回答，格式严格为 <choices>[\"选项一\",\"选项二\"]</choices>，每项不超过 12 个字，用户的第一人称口吻，例如「删掉临时文件」「先不用」。没有提问就不要附。）";

const BLOCK = /<choices>([\s\S]*?)<\/choices>/i;
const OPEN_TAIL = /<choices>[\s\S]*$/i;

/** Pull the offered answers out of a reply and return the reply without the block (also while it is still streaming in). */
export function extractChoices(text: string): { text: string; choices: string[] } {
	const m = BLOCK.exec(text);
	if (!m) return { text: text.replace(OPEN_TAIL, "").trimEnd(), choices: [] };
	let choices: string[] = [];
	try {
		const parsed: unknown = JSON.parse(m[1] ?? "[]");
		if (Array.isArray(parsed)) choices = parsed.filter((c): c is string => typeof c === "string").map((c) => c.trim().slice(0, 24)).filter(Boolean).slice(0, 4);
	} catch {
		/* a malformed block just means no buttons */
	}
	return { text: text.replace(BLOCK, "").trimEnd(), choices };
}
