import { describe, expect, it } from "vitest";
import { gatewayAs, gatewayFormats, modelFormat, modelServes, pickGatewayFormat } from "../src/index.ts";

const g = { format: "openai-completions" as const, baseUrl: "https://x.test/v1", alternates: { "anthropic-messages": "https://x.test", "openai-responses": "  " } as Record<string, string> };

describe("gateway formats", () => {
	it("lists the primary first and skips blank alternates", () => {
		expect(gatewayFormats(g as never)).toEqual(["openai-completions", "anthropic-messages"]);
		expect(gatewayFormats({ format: "openai-responses" })).toEqual(["openai-responses"]);
	});

	it("views the gateway over another protocol with its own base URL", () => {
		const a = gatewayAs(g as never, "anthropic-messages");
		expect(a?.format).toBe("anthropic-messages");
		expect(a?.baseUrl).toBe("https://x.test");
		expect(gatewayAs(g as never, "openai-completions")).toBe(g);
		expect(gatewayAs(g as never, "google-generative-ai")).toBeUndefined();
		expect(gatewayAs(g as never, "openai-responses")).toBeUndefined();
	});

	it("picks the first preferred protocol the gateway speaks", () => {
		expect(pickGatewayFormat(g as never, ["openai-responses", "anthropic-messages"])).toBe("anthropic-messages");
		expect(pickGatewayFormat(g as never, ["google-generative-ai"])).toBeUndefined();
	});
});

describe("per-model formats", () => {
	const gw = { format: "anthropic-messages" as const, alternates: { "openai-completions": "https://x.test/v1", "openai-responses": "https://x.test/v1" } };

	it("opens a model that lists no formats to every protocol", () => {
		expect(modelServes({}, "openai-responses")).toBe(true);
		expect(modelServes({ formats: [] }, "anthropic-messages")).toBe(true);
		expect(modelServes({ formats: ["openai-responses"] }, "anthropic-messages")).toBe(false);
	});

	it("keeps the primary protocol when the model has it, else takes the first one both sides speak", () => {
		expect(modelFormat(gw, {})).toBe("anthropic-messages");
		expect(modelFormat(gw, { formats: ["anthropic-messages", "openai-responses"] })).toBe("anthropic-messages");
		expect(modelFormat(gw, { formats: ["openai-responses"] })).toBe("openai-responses");
		// Nothing in common: stay on the primary so the call fails loudly instead of guessing.
		expect(modelFormat({ format: "anthropic-messages" }, { formats: ["openai-responses"] })).toBe("anthropic-messages");
	});
});
