// Line diff for the update preview. A plain LCS table: skill documents are small, and anything big is not shown line by line.
export interface DiffLine {
	kind: "same" | "add" | "del";
	text: string;
}

const MAX_LINES = 1500;

/** Lines of `a` turned into `b`. Returns undefined when either side is too long to diff cheaply. */
export function diffLines(a: string, b: string): DiffLine[] | undefined {
	const x = a.split("\n");
	const y = b.split("\n");
	if (x.length > MAX_LINES || y.length > MAX_LINES) return undefined;
	const w = y.length + 1;
	const t = new Uint16Array((x.length + 1) * w);
	for (let i = x.length - 1; i >= 0; i--) {
		for (let j = y.length - 1; j >= 0; j--) {
			t[i * w + j] = x[i] === y[j] ? (t[(i + 1) * w + j + 1] ?? 0) + 1 : Math.max(t[(i + 1) * w + j] ?? 0, t[i * w + j + 1] ?? 0);
		}
	}
	const out: DiffLine[] = [];
	let i = 0;
	let j = 0;
	while (i < x.length && j < y.length) {
		if (x[i] === y[j]) out.push({ kind: "same", text: x[i++] as string }), j++;
		else if ((t[(i + 1) * w + j] ?? 0) >= (t[i * w + j + 1] ?? 0)) out.push({ kind: "del", text: x[i++] as string });
		else out.push({ kind: "add", text: y[j++] as string });
	}
	while (i < x.length) out.push({ kind: "del", text: x[i++] as string });
	while (j < y.length) out.push({ kind: "add", text: y[j++] as string });
	return out;
}

/** The changed lines with up to `context` unchanged lines around each change, `...` between far-apart groups. */
export function compactDiff(lines: readonly DiffLine[], context = 2): DiffLine[] {
	const keep = new Array<boolean>(lines.length).fill(false);
	lines.forEach((l, i) => {
		if (l.kind === "same") return;
		for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true;
	});
	const out: DiffLine[] = [];
	let gap = false;
	lines.forEach((l, i) => {
		if (keep[i]) {
			if (gap && out.length) out.push({ kind: "same", text: "…" });
			out.push(l);
			gap = false;
		} else gap = true;
	});
	return out;
}
