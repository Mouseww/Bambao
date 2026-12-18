import { useCallback, useEffect, useRef, useState } from "react";
import { discoverBackend } from "../lib/backend.ts";
import { BambaoClient } from "../lib/client.ts";
import { PetBrain } from "../lib/petBrain.ts";
import { petCall, type PetLive, usePetLive } from "../lib/petLive.ts";
import { speak as petSpeak, stopSpeaking } from "../lib/petVoice.ts";
import { useWake, type WakeStatus } from "../lib/petWake.ts";
import { PetPlayer, type PetStateDef } from "../lib/petPlayer.ts";
import { FeetAnchor } from "../lib/petAnchor.ts";
import { loadSizeIndex, PET_SIZES, petDims, saveHidden, saveSizeIndex, saveWinPos } from "../lib/petPrefs.ts";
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

/**
 * Resizes are anchored to where her feet were put (see petAnchor.ts), not to a re-read of the window, so rounding at
 * fractional DPI and overlapping resizes (the card grows and shrinks in steps) cannot make her creep across the screen.
 */
const anchor = new FeetAnchor();
let resizeChain: Promise<void> = Promise.resolve();
let resizing = 0; // resizes queued or running: window moves reported meanwhile are our own
let quietUntil = 0; // and for a moment after, while the last move events arrive

/** Keep the feet where they are when the window changes size. Calls run one after another. */
function resizeWindow(w: number, h: number): Promise<void> {
	resizing++;
	resizeChain = resizeChain
		.then(async () => {
			const { getCurrentWindow } = await tauriWindow();
			const { LogicalSize, PhysicalPosition } = await import("@tauri-apps/api/dpi");
			const win = getCurrentWindow();
			const read = async () => {
				const [p, s] = await Promise.all([win.outerPosition(), win.outerSize()]);
				return { x: p.x, y: p.y, width: s.width, height: s.height };
			};
			anchor.anchor(await read());
			await win.setSize(new LogicalSize(w, h));
			// The system may not give exactly the size asked for (scaling, rounding): place her by the size it really has.
			const real = await win.outerSize();
			const at = anchor.place(real);
			await win.setPosition(new PhysicalPosition(at.x, at.y));
			// Read it back once: if something moved or clamped the window, put it right again.
			const now = await read();
			if (!anchor.holds(now)) {
				const again = anchor.place({ width: now.width, height: now.height });
				await win.setPosition(new PhysicalPosition(again.x, again.y));
			}
		})
		.catch(() => undefined)
		.finally(() => {
			resizing--;
			quietUntil = Date.now() + 400; // the move events arrive a little later
		});
	return resizeChain;
}

/**
 * The desktop pet. Two stacked canvases: the layered standing girl (idle, greeting, cheering) and the sheet rows (sitting at
 * work, sleeping); only one is visible at a time, switched with a hard cut. Reacts to the pointer, to clicks, and to what the agent is doing.
 * `floating` is the web version: no extra window, so it floats in a corner of the page instead.
 */
const MIC_COLOR: Record<Exclude<WakeStatus, "off">, string> = { listening: "#12a566", denied: "#d93a4a", paused: "#e0a21a" };

/** What the microphone dot means, in the language of the system. */
function micText(s: WakeStatus): string {
	const zh = /^zh/i.test(navigator.language);
	if (s === "listening") return zh ? "正在听（说出她的名字唤醒）" : "Listening for her name";
	if (s === "denied") return zh ? "麦克风被拒绝，唤醒不可用（请在系统设置里允许麦克风）" : "Microphone blocked, wake-up is off (allow it in system settings)";
	if (s === "paused") return zh ? "语音识别连续失败，暂停 5 分钟（检查「语音输入」里的网关）" : "Recognition keeps failing, paused for 5 minutes (check the gateway on the Voice input page)";
	return "";
}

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
	// On a phone (the browser's floating pet) she stands on top of the composer, so her card never covers its settings row.
	const [lift, setLift] = useState<number | null>(null);
	useEffect(() => {
		if (!floating) return;
		const measure = () => {
			const el = window.innerWidth < 768 ? document.querySelector("[data-composer]") : null;
			setLift(el ? Math.max(0, window.innerHeight - el.getBoundingClientRect().top + 8) : null);
		};
		measure();
		const timer = window.setInterval(measure, 500);
		window.addEventListener("resize", measure);
		return () => {
			window.clearInterval(timer);
			window.removeEventListener("resize", measure);
		};
	}, [floating]);
	const [sizeIdx, setSizeIdx] = useState(loadSizeIndex);
	const dims = petDims(PET_SIZES[sizeIdx] ?? 0.6);
	dimsRef.current = dims;
	const cardHRef = useRef(0);
	cardHRef.current = cardH;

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
				// A move that is not our own resize is the user dragging: remember where her feet are now, and save the spot of her body
				// (not of the window, which is taller while the card is open) so she comes back to the same place.
				void win
					.onMoved(({ payload }) => {
						// Our own resize (even one whose event comes late) is not the user dragging.
						if (resizing > 0 || Date.now() < quietUntil || anchor.isOurs(payload)) return;
						void win.outerSize().then((s) => {
							if (resizing > 0) return;
							anchor.moved({ x: payload.x, y: payload.y, width: s.width, height: s.height });
							void win.scaleFactor().then((f) => saveWinPos({ x: Math.round(payload.x + (s.width - dimsRef.current.w * f) / 2), y: Math.round(payload.y + s.height - dimsRef.current.h * f) }));
						});
					})
					.then((off) => (dead ? off() : undo.push(off)));
				// The window is a transparent rectangle bigger than she is. Only her body (opaque pixels) and the card above her take the
				// mouse; everywhere else clicks fall through to whatever is underneath. The cursor is polled anyway, so the check rides on it.
				let passing = false;
				const setPassing = (v: boolean) => {
					if (v === passing) return;
					passing = v;
					void win.setIgnoreCursorEvents(v).catch(() => undefined);
				};
				undo.push(() => void win.setIgnoreCursorEvents(false).catch(() => undefined));
				// The card is a stack of boxes of different widths (a pill, a bubble, the ask box): only the boxes themselves take the mouse,
				// not the gaps between them or the empty sides. Measured live, in the window's own coordinates.
				const overCard = (x: number, y: number): boolean => {
					const card = document.querySelector("[data-pet-card]");
					if (!card) return false;
					const m = 2; // px of slack so the edge does not flicker
					for (const el of Array.from(card.children)) {
						const r = el.getBoundingClientRect();
						// The pop-in animation scales the box, and getBoundingClientRect follows the transform while offsetWidth/Height do not:
						// take the larger of the two around the box's centre, so mid-animation it already counts as its final size.
						const lw = el instanceof HTMLElement ? Math.max(r.width, el.offsetWidth) : r.width;
						const lh = el instanceof HTMLElement ? Math.max(r.height, el.offsetHeight) : r.height;
						const cx = r.left + r.width / 2;
						const cy = r.top + r.height / 2;
						if (Math.abs(x - cx) <= lw / 2 + m && Math.abs(y - cy) <= lh / 2 + m) return true;
					}
					return false;
				};
				const opaqueAt = (x: number, y: number): boolean => {
					const sprite = spriteCanvas.current;
					const cv = sprite && Number.parseFloat(getComputedStyle(sprite).opacity) > 0.5 ? sprite : rigCanvas.current;
					const g = cv?.getContext("2d");
					if (!cv || !g) return true;
					const k = cv.width / Math.max(1, dimsRef.current.w);
					const px = Math.round(x * k);
					const py = Math.round(y * k);
					const r = 3; // a few px of slack so the edge does not flicker
					const x0 = Math.max(0, px - r);
					const y0 = Math.max(0, py - r);
					const w = Math.min(cv.width, px + r + 1) - x0;
					const h = Math.min(cv.height, py + r + 1) - y0;
					if (w <= 0 || h <= 0) return false;
					try {
						const d = g.getImageData(x0, y0, w, h).data;
						for (let i = 3; i < d.length; i += 4) if ((d[i] ?? 0) > 20) return true;
						return false;
					} catch {
						return true;
					}
				};
				poll = window.setInterval(() => {
					void Promise.all([cursorPosition(), win.outerPosition(), win.outerSize()])
						.then(([c, p, s]) => {
							// the window may be taller than she is (the card above her): she stands at its bottom centre
							const f = window.devicePixelRatio || 1;
							const w = dimsRef.current.w * f;
							const h = dimsRef.current.h * f;
							note(aim(c.x, c.y, { left: p.x + (s.width - w) / 2, top: p.y + s.height - h, width: w, height: h }));
							// where the cursor is inside the window, in logical px
							const winLW = s.width / f;
							const winLH = s.height / f;
							const lx = (c.x - p.x) / f;
							const ly = (c.y - p.y) / f;
							const bw = dimsRef.current.w;
							const bh = dimsRef.current.h;
							const bx = lx - (winLW - bw) / 2;
							const by = ly - (winLH - bh);
							let hit = down.current !== null; // never let go in the middle of a press or drag
							if (!hit && cardHRef.current > 0) hit = overCard(lx, ly);
							if (!hit && bx >= 0 && by >= 0 && bx < bw && by < bh) hit = opaqueAt(bx, by);
							setPassing(!hit);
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

	// She reads her new line aloud (not in do-not-disturb, and not a line left over from before this window opened).
	const voice = live?.voice;
	const spoken = useRef("");
	useEffect(() => {
		const b = live?.bubble;
		if (!b || !voice || voice.tts === "off" || b.id === spoken.current) return;
		spoken.current = b.id;
		if (dnd || Date.now() - b.at > 15_000) return;
		void petSpeak(b.text, { mode: voice.tts, voice: voice.ttsVoice, client });
	}, [live?.bubble?.id, voice?.tts]); // eslint-disable-line react-hooks/exhaustive-deps
	// ... and listens for her name: "八宝，看看电脑为什么卡" asks right away; "八宝" alone makes her listen for the next sentence.
	const [mic, setMic] = useState<WakeStatus>("off");
	useWake({
		onStatus: setMic,
		enabled: Boolean(voice?.wake) && !dnd,
		word: voice?.wakeWord ?? "",
		client,
		onWake: () => {
			stopSpeaking();
			void petCall(client, "act", { name: "nod" }).catch(() => undefined);
			setAskOpen(true);
		},
		onCommand: (text) => {
			stopSpeaking();
			setAskOpen(true);
			ask(text);
		},
	});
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
			style={{ position: floating ? "fixed" : "relative", width: winW, height: winH, ...(floating ? { right: pos.right, bottom: lift ?? pos.bottom, zIndex: lift === null ? 60 : 30 } : {}) }}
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
							onHide={() => saveHidden(true)}
							onSettings={() => {
								localStorage.setItem("bambao.pet.openSettings", String(Date.now()));
								if (floating) openSettings("pet");
								else void openMain();
							}}
						/>
					) : null
				}
				live={live}
				askOpen={askOpen} onHeight={onHeight} onDecide={decide} onAsk={(p) => { setAskOpen(true); ask(p); }}onStop={stop} onOpenMain={openChat} onClose={() => setAskOpen(false)} />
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
				title={`${live?.name ?? "Bambao"}${mic === "off" ? "" : ` · ${micText(mic)}`}`}
			>
				<canvas ref={rigCanvas} style={canvasStyle} />
				<canvas ref={spriteCanvas} style={{ ...canvasStyle, opacity: 0 }} />
				{mic !== "off" && (
					<span
						aria-label={micText(mic)}
						style={{ position: "absolute", right: 6, bottom: 6, width: 9, height: 9, borderRadius: 999, pointerEvents: "none", background: MIC_COLOR[mic], boxShadow: "0 0 0 2px rgba(255,255,255,0.85)" }}
					/>
				)}
			</div>
		</div>
	);
}
