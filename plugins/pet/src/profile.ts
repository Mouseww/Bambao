/**
 * What she knows about the user: short statements with where they came from and how sure she is. Only what the user
 * said or clearly showed about themselves goes in; secret-looking text is refused. The sure ones are put in front of
 * the agent so it works the way the user likes; the user can read, correct and delete everything.
 */
import crypto from "node:crypto";
import fs from "node:fs";

export const LAYERS = {
	identity: "身份与环境",
	preference: "偏好",
	habit: "习惯",
	personality: "性格",
	goal: "目标与进行中",
	relation: "与八宝的关系",
} as const;
export type Layer = keyof typeof LAYERS;

export interface Trait {
	id: string;
	text: string;
	layer: Layer;
	source: "stated" | "inferred" | "user";
	confidence: number;
	quote: string;
	count: number;
	createdAt: number;
	updatedAt: number;
}

const SECRET = /(sk-[a-z0-9_-]{16,}|ghp_[a-z0-9]{20,}|AKIA[0-9A-Z]{12,}|eyJ[a-z0-9_-]{20,}\.|-----BEGIN [A-Z ]*PRIVATE KEY|(password|passwd|密码|口令|token|secret|api[_-]?key|密钥)\s*[:：=是为])/i;

export const looksSecret = (s: string) => SECRET.test(s);

const grams = (s: string) => {
	const t = s.toLowerCase().replace(/\s+/g, "");
	const out = new Set<string>();
	for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
	return out;
};
export function similarity(a: string, b: string): number {
	const x = grams(a);
	const y = grams(b);
	if (!x.size || !y.size) return 0;
	let n = 0;
	for (const g of x) if (y.has(g)) n++;
	return n / (x.size + y.size - n);
}

/** Confidence fades for guesses nobody confirmed: half after 60 days. Things the user stated or edited hold. */
export function effective(t: Trait, at = Date.now()): number {
	if (t.source === "user") return 1;
	const days = (at - t.updatedAt) / 86_400_000;
	return t.confidence * (t.source === "stated" ? 1 : Math.pow(0.5, days / 60));
}

export interface Profile {
	traits: Trait[];
	messages: number;
	firstSeen: number;
	days: Record<string, number>;
}

export function createProfile(file: string) {
	let data: Profile = { traits: [], messages: 0, firstSeen: Date.now(), days: {} };
	try {
		data = { ...data, ...(JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Profile>) };
	} catch {
		/* first run */
	}
	const save = () => {
		try {
			fs.writeFileSync(file, JSON.stringify(data));
		} catch {
			/* best effort */
		}
	};
	return {
		data,
		save,
		ranked(): (Trait & { eff: number })[] {
			return data.traits.map((t) => ({ ...t, eff: effective(t) })).sort((a, b) => b.eff - a.eff);
		},
		add(input: { text: string; layer: string; source: string; quote?: string }): { ok: true; id: string; merged: boolean } | { ok: false; error: string } {
			const text = String(input.text ?? "").trim().slice(0, 200);
			if (text.length < 3) return { ok: false, error: "太短了" };
			if (looksSecret(text) || looksSecret(input.quote ?? "")) return { ok: false, error: "看起来像密码或密钥，不会记录" };
			const layer = (input.layer in LAYERS ? input.layer : "preference") as Layer;
			const source = input.source === "user" || input.source === "stated" ? input.source : "inferred";
			const same = data.traits.find((t) => similarity(t.text, text) >= 0.6);
			const at = Date.now();
			if (same) {
				same.count++;
				same.updatedAt = at;
				same.confidence = Math.min(1, same.confidence + (source === "inferred" ? 0.12 : 0.3));
				if (source !== "inferred" && same.source === "inferred") same.source = source;
				save();
				return { ok: true, id: same.id, merged: true };
			}
			const t: Trait = { id: crypto.randomBytes(3).toString("hex"), text, layer, source, confidence: source === "inferred" ? 0.4 : source === "stated" ? 0.75 : 1, quote: String(input.quote ?? "").slice(0, 200), count: 1, createdAt: at, updatedAt: at };
			data.traits.push(t);
			if (data.traits.length > 300) data.traits = data.traits.sort((a, b) => effective(b) - effective(a)).slice(0, 300);
			save();
			return { ok: true, id: t.id, merged: false };
		},
		forget(id: string): boolean {
			const n = data.traits.length;
			data.traits = data.traits.filter((t) => t.id !== id);
			if (data.traits.length !== n) save();
			return data.traits.length !== n;
		},
		update(id: string, p: { text?: string; layer?: string }): boolean {
			const t = data.traits.find((x) => x.id === id);
			if (!t) return false;
			if (p.text && !looksSecret(p.text)) t.text = p.text.trim().slice(0, 200);
			if (p.layer && p.layer in LAYERS) t.layer = p.layer as Layer;
			t.source = "user";
			t.confidence = 1;
			t.updatedAt = Date.now();
			save();
			return true;
		},
		confirm(id: string): boolean {
			const t = data.traits.find((x) => x.id === id);
			if (!t) return false;
			t.source = "user";
			t.confidence = 1;
			t.updatedAt = Date.now();
			save();
			return true;
		},
		clear() {
			data.traits = [];
			save();
		},
	};
}
