import { describe, expect, it } from "vitest";
import { checkCloneUrl, repoNameOf } from "../src/clone.ts";

describe("checkCloneUrl", () => {
	it("accepts https, ssh, git and scp-style addresses", () => {
		for (const u of ["https://github.com/a/b.git", "http://host/a/b", "ssh://git@host/a/b.git", "git://host/a/b.git", "git@github.com:a/b.git"]) {
			expect(checkCloneUrl(`  ${u}  `)).toBe(u);
		}
	});

	it("rejects anything that is not a network address", () => {
		for (const u of ["", "   ", "/etc", "C:\\repo", "./repo", "file:///etc", "ext::sh -c id", "--upload-pack=id", "-u https://x/y", "https://", "https://a b/c"]) {
			expect(() => checkCloneUrl(u), u).toThrow();
		}
	});
});

describe("repoNameOf", () => {
	it("takes the last segment without .git", () => {
		expect(repoNameOf("https://github.com/a/b.git")).toBe("b");
		expect(repoNameOf("https://github.com/a/b/")).toBe("b");
		expect(repoNameOf("git@github.com:a/b.git")).toBe("b");
		expect(repoNameOf("ssh://git@host:22/a/b")).toBe("b");
	});
});
