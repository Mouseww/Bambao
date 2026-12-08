import { useCallback, useEffect, useRef, useState } from "react";
import { discoverBackend } from "../lib/backend.ts";
import { BambaoClient } from "../lib/client.ts";
import { PetBrain } from "../lib/petBrain.ts";
import { petCall, type PetLive, usePetLive } from "../lib/petLive.ts";
import { PetPlayer, type PetStateDef } from "../lib/petPlayer.ts";
import { loadSizeIndex, PET_SIZES, petDims, saveSizeIndex, saveWinPos } from "../lib/petPrefs.ts";
import { openSession, openSettings } from "../lib/store.ts";
import { RigPuppet, type RigData } from "../lib/petRig.ts";
import { CARD_W, PetCard } from "./PetCard.tsx";
import { PetMenu } from "./PetMenu.tsx";

const SKIN = "/pet/bambao-girl";
const RIG = "/pet/rig";
const RIG_STILL_H = 999; // height of the standing figure in still pixels
const CLICK_SLOP = 4; // px the pointer may move and still count as a click
const NEAR_PX = 140; // logical px around the window that count as "close"
const LOOK_PX = 320; // distance at which she looks fully to the side

interface PetJson {
	bambao: {
		extraRows: Record<string, { row: number; frames: number; durationMs: number }>;
		transitions: { blinkRows: Record<string, number> };
	};
}

// Petdex rows 0-8 as built by scripts/pet/build_skin.py; the extra rows come from pet.json.
const BASE_ROWS: Record<string, PetStateDef> = {
	running: { row: 7, frames: 6, ms: 820, posture: "sit" },
	waiting: { row: 6, frames: 6, ms: 1010, posture: "sit" },
	idle: { row: 0, frames: 6, ms: 1100, posture: "stand" },
	failed: { row: 5, frames: 8, ms: 1220, posture: "stand" },
};
const CARD_GAP = 4; // px between the card and her head

function load(src: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () => reject(new Error(`cannot load ${src}`));
		img.src = src;
	});
}

async function tauriWindow() {
	return import("@tauri-apps/api/window");
}

async function openMain(): Promise<void> {
	const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
	const main = await WebviewWindow.getByLabel("main");
	await main?.show();
	await main?.unminimize();
	await main?.setFocus();
}

/** Keep the feet where they are when the window changes size. */
async function resizeWindow(w: number, h: number): Promise<void> {
	const { getCurrentWindow } = await tauriWindow();
	const { LogicalSize, PhysicalPosition } = await import("@tauri-apps/api/dpi");
	const win = getCurrentWindow();
	const [pos, size, f] = await Promise.all([win.outerPosition(), win.outerSize(), win.scaleFactor()]);
	await win.setSize(new LogicalSize(w, h));
	await win.setPosition(new PhysicalPosition(Math.round(pos.x + (size.width - w * f) / 2), Math.round(pos.y + size.height - h * f)));
}

/**
 * The desktop pet. Two stacked canvases: the layered standing girl (idle, greeting, cheering) and the sheet rows (sitting at
 * work, sleeping); only one is visible at a time, switched with a hard cut. Reacts to the pointer, to clicks, and to what the agent is doing.
 * `floating` is the web version: no extra window, so it floats in a corner of the page instead.
 */
export function PetApp({ floating = false }: { floating?: boolean }) {
	const rigCanvas = useRef<HTMLCanvasElement>(null);
	const spriteCanvas = useRef<HTMLCanvasElement>(null);
	const box = useRef<HTMLDivElement>(null);
	const api = useRef<{ click: () => void; dnd: () => boolean; size: (i: number) => void; wheel: () => void; hover: () => void; sync: (live: PetLive) => void }>({ click() {}, dnd: () => false, size() {}, wheel() {}, hover() {}, sync() {} });
	const dimsRef = useRef({ w: 0, h: 0 });
	const [client, setClient] = useState<BambaoClient | null>(null);
	const live = usePetLive(client);
	const [askOpen, setAskOpen] = useState(false);
	const [menuOpen, setMenuOpen] = useState(false);
	const [dnd, setDnd] = useState(false);
	const [cardH, setCardH] = useState(0);
	const [pos, setPos] = useState<{ right: number; bottom: number }>(() => {
		try {
			const v = JSON.parse(localStorage.getItem("bambao.pet.pos") ?? "null") as { right: number; bottom: number } | null;
			if (v && Number.isFinite(v.right) && Number.isFinite(v.bottom)) return v;
		} catch {
			/* default corner */
		}
		return { right: 24, bottom: 16 };
	});
	const [sizeIdx, setSizeIdx] = useState(loadSizeIndex);
	const dims = petDims(PET_SIZES[sizeIdx] ?? 0.6);
	dimsRef.current = dims;

	useEffect(() => {
		let dead = false;
		let client: BambaoClient | undefined;
		let raf = 0;
		let poll: number | undefined;
		const undo: Array<() => void> = [];
		void (async () => {
			const [pet, sheet, extrasSheet, atlas, rigData] = await Promise.all([
				fetch(`${SKIN}/pet.json`).then((r) => r.json() as Promise<PetJson>),
				load(`${SKIN}/spritesheet.webp`),
				load(`${SKIN}/extras.webp`),
				load(`${RIG}/parts.webp`),
				fetch(`${RIG}/rig.json`).then((r) => r.json() as Promise<RigData>),
			]);
			const rc = rigCanvas.current?.getContext("2d");
			const sc = spriteCanvas.current?.getContext("2d");
			if (dead || !rc || !sc || !rigCanvas.current || !spriteCanvas.current) return;
			const states: Record<string, PetStateDef> = { ...BASE_ROWS };
			for (const [name, r] of Object.entries(pet.bambao.extraRows)) states[name] = { row: r.row, frames: r.frames, ms: r.durationMs, posture: name === "sleep" ? "curl" : "stand" };
			const dpr = window.devicePixelRatio || 1;
			const sprite = new PetPlayer(sc, sheet, states, { frameMs: 0, frames: {}, sequences: {}, sheet: extrasSheet, blinkRows: pet.bambao.transitions.blinkRows }, {});
			sprite.transitions = false;
			const rig = new RigPuppet(rc, atlas, rigData);
			const brain = new PetBrain(performance.now());

			let scale = PET_SIZES[loadSizeIndex()] ?? 0.6;
			const fit = () => {
				const { w, h } = petDims(scale);
				for (const c of [rigCanvas.current, spriteCanvas.current]) {
					if (!c) continue;
					c.width = Math.round(w * dpr);
					c.height = Math.round(h * dpr);
				}
				sprite.scale = scale * dpr;
				rig.scale = ((scale * 188) / RIG_STILL_H) * dpr;
				rig.pad = 4 * scale * dpr;
			};
			fit();

			let lastLiveState = "";
			let lastAction = "";
			let shown = "";
			const show = (now: number) => {
				const v = brain.view();
				const key = v.renderer === "rig" ? "rig" : `sprite:${v.state}`;
				if (v.renderer === "rig") rig.setMood(v.mood, now);
				else sprite.setState(v.state, now);
				if (key === shown) return;
				shown = key;
				if (rigCanvas.current) rigCanvas.current.style.opacity = v.renderer === "rig" ? "1" : "0";
				if (spriteCanvas.current) spriteCanvas.current.style.opacity = v.renderer === "sprite" ? "1" : "0";
			};
			const react = () => {
				const now = performance.now();
				const r = brain.near(now);
				if (r === "blink") {
					rig.blink(now);
					sprite.blinkNow(now);
				}
			};
			api.current = {
				click: () => brain.click(performance.now()),
				dnd: () => {
					brain.toggleDnd(performance.now());
					return brain.dnd;
				},
				size: (next) => {
					saveSizeIndex(next);
					setSizeIdx(next);
					scale = PET_SIZES[next] ?? 0.6;
					fit();
				},
				hover: react,
				wheel: () => {
					const next = (loadSizeIndex() + 1) % PET_SIZES.length;
					saveSizeIndex(next);
					setSizeIdx(next);
					scale = PET_SIZES[next] ?? 0.6;
					fit();
				},
				sync: (l) => {
					const now = performance.now();
					brain.setAsking(l.approvals.length > 0, now);
					if (l.state === "error" && lastLiveState !== "error") brain.fail(now);
					lastLiveState = l.state;
					const a = l.action;
					if (a && a.id !== lastAction) {
						lastAction = a.id;
						if (l.now - a.at < 6000) brain.play(a.name, now);
					}
				},
			};

			// where the pointer is, relative to the pet: she looks at it and reacts when it comes close
			const aim = (px: number, py: number, rect: { left: number; top: number; width: number; height: number }) => {
				const hx = rect.left + rect.width / 2;
				const hy = rect.top + rect.height * 0.3;
				rig.look((px - hx) / LOOK_PX, (py - hy) / LOOK_PX);
				const dx = Math.max(rect.left - px, 0, px - (rect.left + rect.width));
				const dy = Math.max(rect.top - py, 0, py - (rect.top + rect.height));
				return Math.hypot(dx, dy) < NEAR_PX;
			};
			let wasNear = false;
			const note = (near: boolean) => {
				if (near && !wasNear) react();
				wasNear = near;
			};
			if (floating) {
				const onMove = (e: MouseEvent) => {
					const r = box.current?.getBoundingClientRect();
					if (r) note(aim(e.clientX, e.clientY, r));
				};
				window.addEventListener("mousemove", onMove);
				undo.push(() => window.removeEventListener("mousemove", onMove));
			} else {
				const { getCurrentWindow, cursorPosition } = await tauriWindow();
				const win = getCurrentWindow();
				void win.onMoved(({ payload }) => saveWinPos({ x: payload.x, y: payload.y })).then((off) => (dead ? off() : undo.push(off)));
				poll = window.setInterval(() => {
					void Promise.all([cursorPosition(), win.outerPosition(), win.outerSize()])
						.then(([c, p, s]) => {
							// the window may be taller than she is (the card above her): she stands at its bottom centre
							const f = window.devicePixelRatio || 1;
							const w = dimsRef.current.w * f;
							const h = dimsRef.current.h * f;
							note(aim(c.x, c.y, { left: p.x + (s.width - w) / 2, top: p.y + s.height - h, width: w, height: h }));
						})
						.catch(() => undefined);
				}, 80);
			}

			const refresh = () =>
				void client
					?.rpc("session.list", {})
					.then((list) => !dead && brain.setRunning(list.filter((s) => s.running).length, performance.now()))
					.catch(() => undefined);
			discoverBackend()
				.then((target) => {
					if (dead || !target) return;
					client = new BambaoClient(target);
					setClient(client);
					client.onFrame((f) => f.type === "sessions.changed" && refresh());
					client.onState((s) => s === "open" && refresh());
					client.connect();
				})
				.catch(() => undefined);

			const tick = (t: number) => {
				brain.tick(t);
				show(t);
				rig.draw(t);
				sprite.draw(t);
				raf = requestAnimationFrame(tick);
			};
			raf = requestAnimationFrame(tick);
		})().catch((e) => console.error("[pet] cannot start", e));
		return () => {
			dead = true;
			cancelAnimationFrame(raf);
			window.clearInterval(poll);
			for (const off of undo) off();
			client?.close();
		};
	}, [floating]);

	// A press that moves becomes a drag of the window; a press that stays is a click.
	const down = useRef<{ x: number; y: number; right: number; bottom: number; dragging: boolean } | null>(null);
	const onPointerDown = (e: React.PointerEvent) => {
		if (e.button !== 0) return;
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		down.current = { x: e.clientX, y: e.clientY, right: pos.right, bottom: pos.bottom, dragging: false };
	};
	const onPointerMove = (e: React.PointerEvent) => {
		const d = down.current;
		if (!d) return;
		const moved = Math.hypot(e.clientX - d.x, e.clientY - d.y);
		if (!d.dragging && moved < CLICK_SLOP) return;
		d.dragging = true;
		if (floating) {
			setPos({
				right: Math.min(window.innerWidth - dims.w, Math.max(0, d.right - (e.clientX - d.x))),
				bottom: Math.min(window.innerHeight - dims.h, Math.max(0, d.bottom - (e.clientY - d.y))),
			});
		} else {
			down.current = null;
			void tauriWindow().then(({ getCurrentWindow }) => getCurrentWindow().startDragging());
		}
	};
	const onPointerUp = () => {
		const d = down.current;
		down.current = null;
		if (!d) return;
		if (!d.dragging) api.current.click();
		else if (floating) localStorage.setItem("bambao.pet.pos", JSON.stringify(pos));
	};

	// The window grows upward to hold the card (a decision, a line, the ask box) and shrinks back when it goes.
	const winW = cardH > 0 ? Math.max(dims.w, CARD_W) : dims.w;
	const winH = dims.h + (cardH > 0 ? cardH + CARD_GAP : 0);
	useEffect(() => {
		if (floating) return;
		void resizeWindow(winW, winH).catch(() => undefined);
	}, [floating, winW, winH]);

	useEffect(() => {
		if (live) api.current.sync(live);
	}, [live]);

	const onHeight = useCallback((h: number) => setCardH(h), []);
	const decide = useCallback((id: string, ok: boolean) => void petCall(client, "jarvis.approve", { id, ok }).catch(() => undefined), [client]);
	const ask = useCallback((prompt: string) => void petCall(client, "ask", { prompt }).catch(() => undefined), [client]);
	const stop = useCallback((id: string) => void petCall(client, "ask.cancel", { id }).catch(() => undefined), [client]);
	const openChat = useCallback(() => {
		// the main window listens for this (PetLauncher) and opens the chat the last request ran in
		const sid = live?.jobs[0]?.sessionId;
		if (floating) return void (sid && openSession(sid));
		if (sid) localStorage.setItem("bambao.pet.openSession", `${sid}:${Date.now()}`);
		void openMain();
	}, [live, floating]);

	const canvasStyle: React.CSSProperties = { position: "absolute", inset: 0, width: dims.w, height: dims.h, pointerEvents: "none" };
	return (
		<div
			className="flex flex-col items-center justify-end"
			style={{ position: floating ? "fixed" : "relative", width: winW, height: winH, ...(floating ? { right: pos.right, bottom: pos.bottom, zIndex: 60 } : {}) }}
		>
			<PetCard
				menu={
					menuOpen ? (
						<PetMenu
							live={live}
							dnd={dnd}
							sizeIdx={sizeIdx}
							onClose={() => setMenuOpen(false)}
							onAsk={() => setAskOpen(true)}
							onDnd={() => setDnd(api.current.dnd())}
							onSize={(i) => api.current.size(i)}
							onFocus={(m) => void petCall(client, m ? "focus.start" : "focus.stop", { minutes: m }).catch(() => undefined)}
							onPatrol={() => void petCall(client, "jarvis.patrol").catch(() => undefined)}
							onOpenMain={() => void openMain()}
							onSettings={() => {
								localStorage.setItem("bambao.pet.openSettings", String(Date.now()));
								if (floating) openSettings("pet");
								else void openMain();
							}}
						/>
					) : null
				}
				live={live}
				askOpen={askOpen} onHeight={onHeight} onDecide={decide} onAsk={ask} onStop={stop} onOpenMain={openChat} onClose={() => setAskOpen(false)} />
			<div
				ref={box}
				style={{ position: "relative", flex: "none", width: dims.w, height: dims.h, cursor: "grab", touchAction: "none", userSelect: "none" }}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onPointerEnter={() => api.current.hover()}
				onDoubleClick={() => setAskOpen((v) => !v)}
				onContextMenu={(e) => {
					e.preventDefault();
					setMenuOpen((v) => !v);
				}}
				onWheel={() => api.current.wheel()}
				title={live?.name ?? "Bambao"}
			>
				<canvas ref={rigCanvas} style={canvasStyle} />
				<canvas ref={spriteCanvas} style={{ ...canvasStyle, opacity: 0 }} />
			</div>
		</div>
	);
}
