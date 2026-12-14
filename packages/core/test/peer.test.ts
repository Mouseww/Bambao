import { describe, expect, it } from "vitest";
import { peerFromGrant, peerInstructions, PEER_MCP_SERVER } from "../src/agent/peer.ts";

const grant = { name: "Office PC", url: "https://a.example.com/mcp/peer-1", token: "t0k" };

describe("peer access", () => {
	it("passes no peer through", () => {
		expect(peerFromGrant(undefined, "claude-code")).toBeUndefined();
	});
	it("accepts Claude Code and Codex", () => {
		expect(peerFromGrant(grant, "claude-code")).toEqual({ name: "Office PC", url: "https://a.example.com/mcp/peer-1", token: "t0k" });
		expect(peerFromGrant(grant, "codex")?.name).toBe("Office PC");
	});
	it("refuses runtimes that cannot leave out their own file tools", () => {
		expect(() => peerFromGrant(grant, "pi")).toThrow();
		expect(() => peerFromGrant(grant, undefined)).toThrow();
		expect(() => peerFromGrant(grant, "opencode")).toThrow();
	});
	it("refuses a bad address, a non-http scheme, or a missing token or name", () => {
		expect(() => peerFromGrant({ ...grant, url: "nope" }, "codex")).toThrow();
		expect(() => peerFromGrant({ ...grant, url: "file:///etc/passwd" }, "codex")).toThrow();
		expect(() => peerFromGrant({ ...grant, token: "" }, "codex")).toThrow();
		expect(() => peerFromGrant({ ...grant, name: " " }, "codex")).toThrow();
	});
	it("tells the agent where its files are, or that they are gone", () => {
		expect(peerInstructions({ name: "Office PC", url: grant.url, token: "x" })).toContain(`"${PEER_MCP_SERVER}"`);
		expect(peerInstructions({ name: "Office PC" })).toContain("no longer connected");
	});
});

import { ccToolSwitches } from "../src/agent/peer.ts";

describe("Claude Code tool switches", () => {
	const native = ["Bash", "Read", "Edit", "Write", "WebFetch", "ExitPlanMode"];
	it("keeps every native tool without a peer", () => {
		expect(ccToolSwitches(undefined, native, ["WebFetch"])).toEqual({ tools: native, disallowed: ["Task", "Agent"] });
	});
	it("with a peer leaves only the tools that do not touch this disk, and bans the rest", () => {
		const r = ccToolSwitches({ name: "A" }, native, ["WebFetch", "ExitPlanMode"]);
		expect(r.tools).toEqual(["WebFetch", "ExitPlanMode"]);
		expect(r.disallowed).toEqual(["Task", "Agent", "Bash", "Read", "Edit", "Write"]);
	});
});
