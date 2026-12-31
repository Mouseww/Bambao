import { describe, expect, it, vi } from "vitest";

const noop = () => undefined;
vi.stubGlobal("window", { matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop }), addEventListener: noop, removeEventListener: noop, innerWidth: 1200 });
vi.stubGlobal("localStorage", { getItem: () => null, setItem: noop, removeItem: noop });
vi.stubGlobal("document", {
	documentElement: { classList: { add: noop, remove: noop, toggle: noop }, style: { setProperty: noop }, dataset: {} },
	querySelector: () => ({ setAttribute: noop }),
	createElement: () => ({ setAttribute: noop }),
	head: { append: noop },
	addEventListener: noop,
	removeEventListener: noop,
	visibilityState: "visible",
});
const store = await import("../src/lib/store.ts");
const { InputQueue } = await import("../src/components/browser/useBrowser.ts");

vi.stubGlobal("requestAnimationFrame", (f: () => void) => setTimeout(f, 0));

const press = { k: "mouse", type: "mouseReleased", x: 1, y: 2, button: "left" } as const;

function queueWith(rpc: (...a: unknown[]) => unknown) {
	store.useStore.setState({ client: { rpc } as never });
	const q = new InputQueue();
	q.tab = "t1";
	return q;
}

describe("input queue replies", () => {
	it("a tap reply carries the field's place for the viewer to lift it above the keyboard", async () => {
		const rpc = vi.fn().mockResolvedValue({ editable: true, rect: [10, 500, 300, 60] });
		const q = queueWith(rpc);
		q.push(press);
		expect(await q.finishTap()).toEqual({ editable: true, rect: [10, 500, 300, 60] });
		expect(rpc).toHaveBeenCalledWith("plugin.call", { plugin: "browser", method: "input", params: { tab: "t1", events: [press], tap: true } });
	});

	it("an empty or failed reply is just 'not a field', never an error", async () => {
		for (const reply of [undefined, null, {}, { editable: false }, { editable: true, rect: "x" }]) {
			const q = queueWith(vi.fn().mockResolvedValue(reply));
			q.push(press);
			const r = await q.finishTap();
			expect(r.editable).toBe(reply && (reply as { editable?: boolean }).editable === true ? true : false);
			expect(r.rect).toBeUndefined();
		}
		const q = queueWith(vi.fn().mockRejectedValue(new Error("offline")));
		q.push(press);
		expect(await q.finishTap()).toEqual({ editable: false });
	});

	it("a plain flush with an empty reply does not throw", async () => {
		const rpc = vi.fn().mockResolvedValue(undefined);
		const q = queueWith(rpc);
		q.push(press);
		await new Promise((r) => setTimeout(r, 10));
		expect(rpc).toHaveBeenCalledTimes(1);
	});

	it("a reply for a tab that is no longer shown is dropped", async () => {
		const q = queueWith(vi.fn().mockImplementation(async () => ((q.tab = "t2"), { editable: true, rect: [0, 0, 1, 1] })));
		q.push(press);
		expect(await q.finishTap()).toEqual({ editable: false });
	});
});
