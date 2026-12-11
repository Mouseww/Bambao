import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const noop = () => undefined;
const store = new Map<string, string>();
const pagehide: (() => void)[] = [];
const win = {
	matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop }),
	addEventListener: (name: string, fn: () => void) => {
		if (name === "pagehide") pagehide.push(fn);
	},
	removeEventListener: noop,
	innerWidth: 1200,
};
vi.stubGlobal("window", win);
vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
vi.stubGlobal("document", {
	documentElement: { classList: { add: noop, remove: noop, toggle: noop }, style: { setProperty: noop }, dataset: {} },
	querySelector: () => ({ setAttribute: noop }),
	createElement: () => ({ setAttribute: noop }),
	head: { append: noop },
	addEventListener: noop,
	removeEventListener: noop,
	visibilityState: "visible",
});
const { BambaoClient } = await import("../src/lib/client.ts");
const { logConn, readConnLog, safeUrl } = await import("../src/lib/connLog.ts");

class FakeSocket {
	static last: FakeSocket | undefined;
	static readonly OPEN = 1;
	readyState = 0;
	binaryType = "";
	onopen: (() => void) | null = null;
	onerror: (() => void) | null = null;
	onmessage: ((ev: { data: unknown }) => void) | null = null;
	onclose: ((ev: { code: number; reason: string; wasClean: boolean }) => void) | null = null;
	constructor(readonly url: string) {
		FakeSocket.last = this;
	}
	send() {}
	close() {}
	open() {
		this.readyState = 1;
		this.onopen?.();
	}
	hello(authRequired = false) {
		this.onmessage?.({ data: JSON.stringify({ type: "hello", authRequired }) });
	}
}

const events = (label: string) => readConnLog().filter((e) => e.label === label);
const names = (label: string) => events(label).map((e) => e.event);

beforeEach(() => vi.stubGlobal("WebSocket", FakeSocket));
afterEach(() => vi.useRealTimers());

describe("connection log", () => {
	it("records a successful connect and never the token in the url", () => {
		const client = new BambaoClient({ wsUrl: "ws://host:9/ws?token=SECRET", httpBase: "http://host:9", label: "ok" });
		client.connect();
		FakeSocket.last?.open();
		FakeSocket.last?.hello();
		client.close();
		expect(names("ok")).toEqual(["state", "connect", "ws-open", "hello", "state"]);
		expect(JSON.stringify(events("ok"))).not.toContain("SECRET");
	});

	it("records close code, reason and the retry it schedules", () => {
		vi.useFakeTimers();
		const client = new BambaoClient({ wsUrl: "ws://h/ws", httpBase: "http://h", label: "close" });
		client.connect();
		FakeSocket.last?.open();
		FakeSocket.last?.hello();
		FakeSocket.last?.onclose?.({ code: 1006, reason: "gone", wasClean: false });
		const close = events("close").find((e) => e.event === "ws-close");
		expect(close?.data).toMatchObject({ code: 1006, reason: "gone", clean: false, state: "open" });
		expect(names("close")).toContain("retry-scheduled");
		client.close();
	});

	it("records why the watchdog gave up on a connection that never came up", async () => {
		vi.useFakeTimers();
		const client = new BambaoClient({ wsUrl: "ws://h/ws", httpBase: "http://h", label: "stuck" });
		client.connect();
		await vi.advanceTimersByTimeAsync(30_000);
		const drop = events("stuck").find((e) => e.event === "drop");
		expect(drop?.data).toMatchObject({ why: "connect-timeout", state: "connecting" });
		client.close();
	});

	it("records the sign-in request from the server", () => {
		const client = new BambaoClient({ wsUrl: "ws://h/ws", httpBase: "http://h", label: "auth" });
		client.connect();
		FakeSocket.last?.hello(true);
		const hello = events("auth").find((e) => e.event === "hello");
		expect(hello?.data).toMatchObject({ authRequired: true, haveToken: false });
		client.close();
	});

	it("keeps only the newest 300 entries", () => {
		for (let i = 0; i < 350; i++) logConn("cap", "e", { i });
		const all = readConnLog();
		expect(all.length).toBe(300);
		expect(all.at(-1)?.data?.i).toBe(349);
	});

	it("persists to localStorage and is readable through window.__bambaoConnLog", () => {
		logConn("persist", "marker");
		for (const fn of pagehide) fn();
		const saved = JSON.parse(store.get("bambao.connlog") ?? "[]") as { event: string }[];
		expect(saved.some((e) => e.event === "marker")).toBe(true);
		const viaWindow = JSON.parse((win as unknown as { __bambaoConnLog: () => string }).__bambaoConnLog()) as { event: string }[];
		expect(viaWindow.some((e) => e.event === "marker")).toBe(true);
	});

	it("strips query and credentials from urls", () => {
		expect(safeUrl("ws://user:pw@host:9/ws?token=SECRET")).toBe("ws://host:9/ws");
		expect(JSON.stringify(readConnLog())).not.toContain("SECRET");
	});
});
