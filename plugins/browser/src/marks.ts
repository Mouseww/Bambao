// Marks drawn on a screenshot (boxes, arrows, labels, numbered points) so the user is shown exactly where to look.
// They are painted as an overlay inside the page just before the capture, then removed: no image library, and the
// marks line up with the page whatever the zoom or device pixel ratio.

export type MarkType = "box" | "arrow" | "text" | "point";

/** What the model sends. Coordinates are CSS pixels from the top-left corner of the screenshot. */
export interface MarkInput {
	type: MarkType;
	/** box / arrow: mark this element instead of giving coordinates. */
	ref?: string;
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	/** arrow: where it starts (x, y is the tip). Defaults to 80px up and left of the tip. */
	fromX?: number;
	fromY?: number;
	text?: string;
	color?: string;
}

/** A mark with its position in page coordinates, ready to paint. */
export interface PlacedMark {
	type: MarkType;
	x: number;
	y: number;
	width: number;
	height: number;
	fromX: number;
	fromY: number;
	text: string;
	color: string;
}

export const MAX_MARKS = 20;
const COLORS: Record<string, string> = { red: "#e5262b", green: "#16a34a", blue: "#2563eb", orange: "#f97316", yellow: "#eab308", purple: "#9333ea" };
const TYPES = new Set<string>(["box", "arrow", "text", "point"]);

export function markColor(c: unknown): string {
	if (typeof c !== "string") return COLORS.red!;
	const v = c.trim().toLowerCase();
	return COLORS[v] ?? (/^#[0-9a-f]{6}$/.test(v) ? v : COLORS.red!);
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Keeps well-formed marks only; a bad one is an error the model can fix, not a silently missing drawing. */
export function parseMarks(raw: unknown): MarkInput[] {
	if (raw === undefined || raw === null) return [];
	if (!Array.isArray(raw)) throw new Error("marks 应为数组");
	if (raw.length > MAX_MARKS) throw new Error(`marks 最多 ${MAX_MARKS} 个`);
	return raw.map((m, i) => {
		const r = (m ?? {}) as Record<string, unknown>;
		if (typeof r.type !== "string" || !TYPES.has(r.type)) throw new Error(`marks[${i}].type 应为 box / arrow / text / point`);
		const mark: MarkInput = { type: r.type as MarkType };
		if (typeof r.ref === "string") mark.ref = r.ref;
		for (const k of ["x", "y", "width", "height", "fromX", "fromY"] as const) {
			const v = num(r[k]);
			if (v !== undefined) mark[k] = v;
		}
		if (typeof r.text === "string") mark.text = r.text.slice(0, 80);
		if (typeof r.color === "string") mark.color = r.color;
		const needsRef = (mark.type === "box" || mark.type === "arrow") && mark.ref;
		if (!needsRef) {
			if (mark.x === undefined || mark.y === undefined) throw new Error(`marks[${i}] 需要 x 和 y${mark.type === "box" ? "（和 width、height）" : ""}，或者给 box / arrow 一个 ref`);
			if (mark.type === "box" && (!mark.width || !mark.height || mark.width <= 0 || mark.height <= 0)) throw new Error(`marks[${i}] 的 box 需要正的 width 和 height`);
			if (mark.type === "text" && !mark.text) throw new Error(`marks[${i}] 的 text 需要 text`);
		}
		return mark;
	});
}

/** Expression that paints the marks and returns nothing. Marks go in as JSON data, never spliced into code. */
export function paintScript(marks: PlacedMark[]): string {
	return `((marks) => {
  const old = document.getElementById("__bambao_marks"); if (old) old.remove();
  const root = document.createElement("div");
  root.id = "__bambao_marks";
  root.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;overflow:visible;z-index:2147483647;pointer-events:none;margin:0;padding:0";
  const NS = "http://www.w3.org/2000/svg";
  const label = (text, x, y, color, anchorBottom) => {
    const d = document.createElement("div");
    d.textContent = text;
    d.style.cssText = "position:absolute;left:" + x + "px;top:" + y + "px;padding:3px 8px;border-radius:6px;font:700 16px/1.3 system-ui,'Microsoft YaHei',sans-serif;color:#fff;white-space:nowrap;background:" + color + ";box-shadow:0 1px 4px rgba(0,0,0,.4);" + (anchorBottom ? "transform:translateY(-100%);" : "");
    root.appendChild(d);
  };
  for (const m of marks) {
    if (m.type === "box") {
      const d = document.createElement("div");
      d.style.cssText = "position:absolute;box-sizing:border-box;left:" + m.x + "px;top:" + m.y + "px;width:" + m.width + "px;height:" + m.height + "px;border:4px solid " + m.color + ";border-radius:6px;box-shadow:0 0 0 2px rgba(255,255,255,.85)";
      root.appendChild(d);
      if (m.text) { if (m.y >= 34) label(m.text, m.x, m.y - 6, m.color, true); else label(m.text, m.x, m.y + m.height + 6, m.color, false); }
    } else if (m.type === "arrow") {
      const svg = document.createElementNS(NS, "svg");
      svg.setAttribute("width", "1"); svg.setAttribute("height", "1");
      svg.style.cssText = "position:absolute;left:0;top:0;overflow:visible";
      const dx = m.x - m.fromX, dy = m.y - m.fromY, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
      const head = 18, bx = m.x - ux * head, by = m.y - uy * head;
      const line = document.createElementNS(NS, "line");
      for (const [k, v] of [["x1", m.fromX], ["y1", m.fromY], ["x2", bx], ["y2", by], ["stroke", m.color], ["stroke-width", 5], ["stroke-linecap", "round"]]) line.setAttribute(k, String(v));
      const tri = document.createElementNS(NS, "polygon");
      tri.setAttribute("points", [m.x, m.y, bx - uy * 10, by + ux * 10, bx + uy * 10, by - ux * 10].join(","));
      tri.setAttribute("fill", m.color);
      svg.appendChild(line); svg.appendChild(tri);
      root.appendChild(svg);
      if (m.text) label(m.text, m.fromX - 4, m.fromY - 8, m.color, true);
    } else if (m.type === "point") {
      const d = document.createElement("div");
      d.textContent = m.text || "";
      d.style.cssText = "position:absolute;box-sizing:border-box;left:" + (m.x - 16) + "px;top:" + (m.y - 16) + "px;width:32px;height:32px;border-radius:50%;background:" + m.color + ";border:3px solid #fff;color:#fff;font:700 16px/26px system-ui,sans-serif;text-align:center;box-shadow:0 1px 4px rgba(0,0,0,.45)";
      root.appendChild(d);
    } else {
      label(m.text, m.x, m.y, m.color, false);
    }
  }
  document.documentElement.appendChild(root);
})(${JSON.stringify(marks).replace(/</g, "\\u003c")})`;
}

export const CLEAR_MARKS = `(() => { const el = document.getElementById("__bambao_marks"); if (el) el.remove(); })()`;
