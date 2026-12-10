/** Models wrap JSON in prose and fences, and long answers get cut off. These helpers take what is usable. */

/** Drops reasoning blocks and markdown fences. */
export function cleanOutput(text: string): string {
	return text
		.replace(/<think>[\s\S]*?<\/think>/gi, "")
		.replace(/```(?:json|JSON)?\s*\n?/g, "")
		.replace(/```/g, "")
		.trim();
}

/** Balanced `{...}` / `[...]` slices in order of appearance; strings and escapes are respected. */
export function balancedSlices(text: string): string[] {
	const out: string[] = [];
	let i = 0;
	while (i < text.length) {
		const open = text[i];
		if (open !== "{" && open !== "[") {
			i++;
			continue;
		}
		const end = scan(text, i);
		if (end > i) {
			out.push(text.slice(i, end + 1));
			i = end + 1;
		} else {
			i++;
		}
	}
	return out;
}

/** Index of the bracket that closes the one at `start`, or -1 when it never closes. */
function scan(text: string, start: number): number {
	const stack: string[] = [];
	let inStr = false;
	for (let i = start; i < text.length; i++) {
		const c = text[i]!;
		if (inStr) {
			if (c === "\\") i++;
			else if (c === '"') inStr = false;
			continue;
		}
		if (c === '"') inStr = true;
		else if (c === "{" || c === "[") stack.push(c === "{" ? "}" : "]");
		else if (c === "}" || c === "]") {
			if (stack.pop() !== c) return -1;
			if (!stack.length) return i;
		}
	}
	return -1;
}

/** The first JSON value in the text that parses. Prefers the biggest one. */
export function parseJson<T = unknown>(text: string): T | undefined {
	const cleaned = cleanOutput(text);
	try {
		return JSON.parse(cleaned) as T;
	} catch {
		// fall through to slices
	}
	const slices = balancedSlices(cleaned).sort((a, b) => b.length - a.length);
	for (const s of slices) {
		try {
			return JSON.parse(s) as T;
		} catch {
			// try the next one
		}
	}
	return undefined;
}

/**
 * Complete objects from an array that may have been cut off mid-way. `key` names the array when it sits inside an
 * object (`{"events":[...]}`); without it the first array in the text is used.
 */
export function salvageObjects<T = Record<string, unknown>>(text: string, key?: string): T[] {
	const cleaned = cleanOutput(text);
	let from = 0;
	if (key) {
		const m = new RegExp(`"${key}"\\s*:\\s*\\[`).exec(cleaned);
		if (!m) return [];
		from = m.index + m[0].length - 1;
	} else {
		from = cleaned.indexOf("[");
		if (from < 0) return [];
	}
	const out: T[] = [];
	let i = from + 1;
	while (i < cleaned.length) {
		const c = cleaned[i]!;
		if (c === "]") break;
		if (c === "{") {
			const end = scan(cleaned, i);
			if (end < 0) break;
			try {
				out.push(JSON.parse(cleaned.slice(i, end + 1)) as T);
			} catch {
				// a broken object inside the array is skipped
			}
			i = end + 1;
			continue;
		}
		i++;
	}
	return out;
}

/** Objects of the array named `key`: from a clean parse when possible, else salvaged from a cut-off answer. */
export function objectsOf<T = Record<string, unknown>>(text: string, key: string): T[] {
	const parsed = parseJson<unknown>(text);
	if (Array.isArray(parsed)) return parsed.filter((x): x is T => !!x && typeof x === "object");
	if (parsed && typeof parsed === "object") {
		const v = (parsed as Record<string, unknown>)[key];
		if (Array.isArray(v)) return v.filter((x): x is T => !!x && typeof x === "object");
	}
	return salvageObjects<T>(text, key).length ? salvageObjects<T>(text, key) : salvageObjects<T>(text);
}

export const str = (v: unknown, max = 4000): string => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");
