import { describe, expect, it } from "vitest";
import { CHEER_MS, DONE_MS, ERROR_MS, GREET_MS, PetBrain, REACT_GAP_MS, SLEEP_AFTER_MS } from "../src/lib/petBrain.ts";

const mood = (b: PetBrain) => {
	const v = b.view();
	return v.renderer === "rig" ? v.mood : v.state;
};

describe("PetBrain", () => {
	it("greets, then settles to idle", () => {
		const b = new PetBrain(0, () => 0.9);
		expect(mood(b)).toBe("wave");
		b.tick(GREET_MS + 1);
		expect(mood(b)).toBe("idle");
	});

	it("works while sessions run and cheers when the last one ends", () => {
		const b = new PetBrain(0, () => 0.9);
		b.tick(GREET_MS + 1);
		b.setRunning(2, 5000);
		expect(b.view()).toEqual({ renderer: "sprite", state: "running" });
		b.setRunning(1, 6000);
		expect(mood(b)).toBe("running");
		b.setRunning(0, 7000);
		expect(mood(b)).toBe("joy");
		b.tick(7000 + DONE_MS + 1);
		expect(mood(b)).toBe("idle");
	});

	it("falls asleep after a quiet while and wakes with a greeting on a click", () => {
		const b = new PetBrain(0, () => 0.9);
		b.tick(GREET_MS + 1);
		b.tick(GREET_MS + SLEEP_AFTER_MS + 10);
		expect(mood(b)).toBe("sleep");
		b.click(200_000);
		expect(mood(b)).toBe("wave");
	});

	it("cheers when clicked while idle", () => {
		const b = new PetBrain(0, () => 0.9);
		b.tick(GREET_MS + 1);
		b.click(3000);
		expect(mood(b)).toBe("joy");
		b.tick(3000 + CHEER_MS + 1);
		expect(mood(b)).toBe("idle");
	});

	it("reacts to the pointer at most once per gap", () => {
		const b = new PetBrain(0, () => 0.1);
		b.tick(GREET_MS + 1);
		expect(b.near(3000)).toBe("wave");
		expect(b.near(3000 + REACT_GAP_MS - 1)).toBeUndefined();
		b.tick(3000 + 1500);
		expect(b.near(3000 + REACT_GAP_MS + 1)).toBe("wave");
	});

	it("only blinks when the pointer comes close while she is busy", () => {
		const b = new PetBrain(0, () => 0.1);
		b.setRunning(1, 10);
		expect(b.near(100)).toBe("blink");
		expect(mood(b)).toBe("running");
	});

	it("do-not-disturb keeps her asleep until clicked", () => {
		const b = new PetBrain(0, () => 0.1);
		b.tick(GREET_MS + 1);
		b.toggleDnd(2000);
		expect(mood(b)).toBe("sleep");
		expect(b.near(3000)).toBeUndefined();
		b.setRunning(0, 4000);
		expect(mood(b)).toBe("sleep");
		b.click(5000);
		expect(mood(b)).toBe("wave");
	});

	it("holds up the sign while something waits for the user, then goes back to work", () => {
		const b = new PetBrain(0, () => 0.9);
		b.tick(GREET_MS + 1);
		b.setRunning(1, 2000);
		b.setAsking(true, 3000);
		expect(mood(b)).toBe("ask");
		b.setRunning(0, 4000); // the run ends while the sign is up: it stays up
		expect(mood(b)).toBe("ask");
		b.tick(4000 + DONE_MS + 1);
		expect(mood(b)).toBe("ask");
		b.setAsking(false, 9000);
		expect(mood(b)).toBe("idle");
	});

	it("looks worried for a moment after a failure", () => {
		const b = new PetBrain(0, () => 0.9);
		b.tick(GREET_MS + 1);
		b.fail(2000);
		expect(mood(b)).toBe("failed");
		b.tick(2000 + ERROR_MS + 1);
		expect(mood(b)).toBe("idle");
	});
});
