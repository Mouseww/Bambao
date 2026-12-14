/** Pure helpers for drawn faces and the three-part persona; no browser or store imports, so tests can load them. */
export const BOT_SHAPES = ["drop", "blob", "star", "flower", "loaf", "squircle"] as const;
export type BotShape = (typeof BOT_SHAPES)[number];

export interface PersonaParts {
	rules?: string;
	duty?: string;
	task?: string;
}

/** The persona as one text: the three parts in order. */
export const joinParts = (p: PersonaParts): string => [p.rules, p.duty, p.task].filter(Boolean).join("\n\n");

/** What goes to the market: rules and standing job, never the current assignment. */
export const sharedPersona = (b: { persona: string; parts?: PersonaParts }): string => (b.parts ? [b.parts.rules, b.parts.duty].filter(Boolean).join("\n\n") : b.persona);
