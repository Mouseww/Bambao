import { Type } from "typebox";
import { definePlugin } from "@bambao/plugin-sdk";
import { CHOICE_MAX_OPTIONS, CHOICE_MAX_QUESTIONS, CHOICE_PLUGIN, CHOICE_TOOL, CHOICE_TOPIC, type ChoiceOutcome, formatChoiceResult, parseChoiceQuestions } from "@bambao/protocol";
import { type AnswerInput, createChoiceBox } from "./box.ts";

const GUIDELINES = [
	`When the user has to decide between options before you can go on (an approach, a format, a scope), call ${CHOICE_TOOL} instead of listing the options in your reply. Do not repeat the question or the options in text: the panel shows them.`,
	`${CHOICE_TOOL}: give each question 2 to ${CHOICE_MAX_OPTIONS} short options, most likely first, with a one-line description when the trade-off is not obvious. Never add an "other" option: the panel always offers one where the user types their own answer.`,
	`Ask several related questions in one ${CHOICE_TOOL} call (up to ${CHOICE_MAX_QUESTIONS}, each with a short header) rather than one call after another.`,
	`Only ask what you cannot decide or look up yourself. If the result says nobody can answer, decide and state the assumption. If the user replied in their own words instead of picking, follow what they wrote.`,
];

export default definePlugin({
	name: CHOICE_PLUGIN,
	version: "0.1.0",
	// Safe to switch off: the model then asks in plain text.
	optional: true,
	setup(ctx) {
		const box = createChoiceBox({
			changed: (pending) => ctx.stream.publish(CHOICE_TOPIC, pending),
			now: () => Date.now(),
		});

		ctx.rpc("pending", async () => ({ pending: box.pending() }));
		ctx.rpc("answer", async (params) => {
			const p = (params ?? {}) as { id?: unknown; answers?: unknown; reply?: unknown };
			const input: AnswerInput = typeof p.reply === "string" ? { reply: p.reply } : { answers: Array.isArray(p.answers) ? (p.answers as { answer: string; other?: boolean }[]) : [] };
			return box.answer(String(p.id ?? ""), input);
		});

		ctx.tools.register({
			name: CHOICE_TOOL,
			label: "向用户提问",
			description:
				"Ask the user to choose between options and wait for the answer. The chat shows the questions as a panel with your options plus an 'other' field for their own words. Use it whenever the user must decide before you continue, instead of listing options in your reply.",
			promptSnippet: `${CHOICE_TOOL}: let the user pick between options (shown as a panel); use it instead of listing choices in text`,
			promptGuidelines: GUIDELINES,
			// Asking changes nothing, so a read-only run may ask too.
			annotations: { readOnlyHint: true },
			parameters: Type.Object({
				questions: Type.Array(
					Type.Object({
						question: Type.String({ description: "The full question, ending with a question mark" }),
						header: Type.Optional(Type.String({ description: "2-6 word label for the question's tab, e.g. 导出范围" })),
						options: Type.Array(
							Type.Object({
								label: Type.String({ description: "The choice, a few words" }),
								description: Type.Optional(Type.String({ description: "One line on what it means or costs" })),
							}),
							{ minItems: 2, maxItems: CHOICE_MAX_OPTIONS },
						),
					}),
					{ minItems: 1, maxItems: CHOICE_MAX_QUESTIONS },
				),
			}),
			async execute(_id, params, signal, _onUpdate, tctx) {
				const questions = parseChoiceQuestions(params);
				const outcome: ChoiceOutcome = !tctx.hasUI || !tctx.sessionId ? { kind: "unattended" } : await box.ask(tctx.sessionId, questions, signal);
				return { content: [{ type: "text", text: formatChoiceResult(outcome) }], details: { choice: { questions, outcome } } };
			},
		});
	},
});
