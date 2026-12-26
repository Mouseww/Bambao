import { describe, expect, it } from "vitest";
import { ShellUpdate } from "../src/shell-update.ts";

const managed = { BAMBAO_SHELL_UPDATE: "1", BAMBAO_APP_VERSION: "0.52.21" } as NodeJS.ProcessEnv;

describe("ShellUpdate", () => {
	it("is not managed without a desktop app and never asks one", () => {
		const said: string[] = [];
		const u = new ShellUpdate({} as NodeJS.ProcessEnv, (l) => said.push(l));
		expect(u.get().managed).toBe(false);
		u.check(false);
		u.install();
		expect(said).toEqual([]);
	});

	it("asks the app to check, then to install what it found", () => {
		const said: string[] = [];
		const u = new ShellUpdate(managed, (l) => said.push(l));
		expect(u.check(true).phase).toBe("checking");
		u.onLine('UPDATE {"state":"available","version":"0.53.0","notes":"n"}');
		expect(u.get()).toMatchObject({ phase: "available", latest: "0.53.0", version: "0.52.21" });
		expect(u.install().phase).toBe("installing");
		u.onLine('UPDATE {"state":"installing","received":5,"total":10}');
		expect(u.get()).toMatchObject({ received: 5, total: 10 });
		expect(said).toEqual(["BAMBAO_UPDATE check preview", "BAMBAO_UPDATE install"]);
	});

	it("will not install before a check found something, and shows the app's errors", () => {
		const said: string[] = [];
		const u = new ShellUpdate(managed, (l) => said.push(l));
		u.install();
		expect(said).toEqual([]);
		u.check(false);
		u.onLine('UPDATE {"state":"error","error":"offline"}');
		expect(u.get()).toMatchObject({ phase: "error", error: "offline" });
		u.onLine("not an update line");
		expect(u.get().phase).toBe("error");
	});

	it("a server started without an app updates itself only when told how", () => {
		expect(new ShellUpdate({ BAMBAO_UPDATE_COMMAND: "echo hi" } as NodeJS.ProcessEnv).get().managed).toBe(true);
		expect(new ShellUpdate({} as NodeJS.ProcessEnv).get().managed).toBe(false);
	});

	it("runs the custom command on install, then exits for the process manager", async () => {
		let exited = false;
		const u = new ShellUpdate({ BAMBAO_UPDATE_COMMAND: "node -e 0" } as NodeJS.ProcessEnv, () => {}, () => { exited = true; });
		u.check(false);
		await new Promise((r) => setTimeout(r, 20));
		expect(u.get().phase).toBe("available");
		u.install();
		await new Promise((r) => setTimeout(r, 1800));
		expect(exited).toBe(true);
	});
});
