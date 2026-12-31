// Runs in an isolated world of every page (pages cannot see it). It reports what a streamed picture cannot show:
// the mouse cursor, text input targets, native <select> popups, the context menu and copied text. Messages go out
// through a CDP binding that only this world has.

export const WORLD = "bambao";
export const BINDING = "__prometheusBridge";

export const PAGE_SCRIPT = `(() => {
	if (window.__prometheusInstalled) return;
	window.__prometheusInstalled = true;
	const send = (msg) => { try { window.${BINDING}(JSON.stringify(msg)); } catch {} };
	const top = window === window.top;

	// Only a real click on a writable text control can request the viewer's keyboard. Focus alone is not
	// enough: autofocus and pages that retain focus when tapping elsewhere must not summon it.
	const textTypes = new Set(["text", "search", "tel", "url", "email", "password", "number"]);
	// Editors that keep a hidden textarea away from where the user taps (Monaco, CodeMirror, xterm, Ace).
	const EDITORS = ".monaco-editor, .CodeMirror, .cm-editor, .xterm, .ace_editor";
	const deepActive = (root) => {
		let a = root.activeElement;
		while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
		return a;
	};
	// What had the focus when the gesture began, to tell "this tap moved the focus into a field" from "a field kept it".
	let downActive = null;
	const noteDown = () => { downActive = deepActive(document); };
	document.addEventListener("pointerdown", noteDown, true);
	document.addEventListener("mousedown", noteDown, true);
	const writable = (active) => {
		if (!active || active.inputMode === "none" || active.matches(":disabled, [readonly]")) return false;
		return active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && textTypes.has(active.type)) || active.isContentEditable;
	};
	// The field the tap wants to type into, or null.
	const keyboardField = (target) => {
		if (!(target instanceof Element) || !target.isConnected) return null;
		const active = deepActive(target.getRootNode()) || target.getRootNode().activeElement;
		if (!writable(active)) return null;
		const direct = active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement
			? active === target || target.closest("label")?.control === active
			: target.isContentEditable && active.contains(target);
		if (direct) return active;
		// A code editor, a terminal, or a container whose script focuses its field: the tap landed near the field,
		// or moved the focus into it, rather than hitting it. A field that merely kept the focus does not count.
		if (active.closest(EDITORS)?.contains(target)) return active;
		return active !== downActive ? active : null;
	};
	// Where the field is in the top page's viewport (CSS px), so the viewer can keep it above its keyboard.
	const rectOf = (el) => {
		const r = el.getBoundingClientRect();
		let x = r.left, y = r.top, w = window;
		try {
			while (w !== w.top && w.frameElement) {
				const f = w.frameElement.getBoundingClientRect();
				x += f.left; y += f.top; w = w.parent;
			}
		} catch {}
		return [x, y, r.width, r.height];
	};
	document.addEventListener("click", (e) => {
		if (!e.isTrusted || e.button !== 0 || !e.detail) return;
		const target = e.composedPath()[0];
		// Let click handlers (including a blur or removal of the field) and label activation finish.
		const time = Math.round(performance.timeOrigin + e.timeStamp);
		setTimeout(() => {
			const field = keyboardField(target);
			send({ t: "click", time, editable: !!field, ...(field ? { rect: rectOf(field) } : {}) });
		}, 0);
	}, true);

	let cursor = "";
	let pending = null;
	let queued = false;
	const cursorOf = (el) => {
		if (!(el instanceof Element)) return "default";
		const c = getComputedStyle(el).cursor;
		if (c && c !== "auto") return c;
		if (el.closest("a[href],button,[role=button],label[for],summary,select")) return "pointer";
		if (el.closest("input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=range]):not([type=color]),textarea,[contenteditable=''],[contenteditable=true]")) return "text";
		const t = el.childNodes.length && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
		return t ? "text" : "default";
	};
	if (top) document.addEventListener("mousemove", (e) => {
		pending = e.target;
		if (queued) return;
		queued = true;
		requestAnimationFrame(() => {
			queued = false;
			const c = cursorOf(pending);
			if (c !== cursor) { cursor = c; send({ t: "cursor", v: c }); }
		});
	}, { capture: true, passive: true });

	document.addEventListener("mousedown", (e) => {
		const s = e.target instanceof Element ? e.target.closest("select") : null;
		if (!s || s.multiple || s.size > 1 || s.disabled || e.button !== 0) return;
		e.preventDefault();
		s.focus();
		const r = s.getBoundingClientRect();
		const options = [];
		for (const el of s.querySelectorAll("option")) {
			const g = el.parentElement && el.parentElement.tagName === "OPTGROUP" ? el.parentElement.label : undefined;
			options.push({ label: el.label || el.textContent.trim(), value: el.value, disabled: el.disabled || (el.parentElement && el.parentElement.disabled) || false, selected: el.selected, group: g });
		}
		send({ t: "select", x: e.clientX, y: e.clientY, rect: [r.left, r.top, r.width, r.height], options, frame: !top });
	}, true);

	if (top) document.addEventListener("contextmenu", (e) => {
		const el = e.target instanceof Element ? e.target : null;
		const a = el && el.closest("a[href]");
		const img = el && el.closest("img");
		const ed = el && el.closest("input,textarea,[contenteditable=''],[contenteditable=true]");
		let sel = String(getSelection() || "");
		const ae = document.activeElement;
		if (!sel && ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA") && typeof ae.selectionStart === "number") sel = ae.value.slice(ae.selectionStart, ae.selectionEnd);
		send({ t: "menu", x: e.clientX, y: e.clientY, link: a ? a.href : undefined, image: img ? img.currentSrc || img.src : undefined, selection: sel.slice(0, 100000), editable: !!ed });
	}, true);

	const copied = () => {
		let text = String(getSelection() || "");
		const ae = document.activeElement;
		if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA") && typeof ae.selectionStart === "number" && ae.type !== "password") text = ae.value.slice(ae.selectionStart, ae.selectionEnd);
		if (text) send({ t: "copy", text: text.slice(0, 1000000) });
	};
	document.addEventListener("copy", copied, true);
	document.addEventListener("cut", copied, true);
})();`;
