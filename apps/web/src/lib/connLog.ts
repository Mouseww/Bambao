// A small ring buffer of connection events (connect, open, hello, close code, retry, watchdog drops), kept in localStorage so it survives
// a reload and can be read after the connection got stuck. It never records tokens: URLs are reduced to host and path.

const KEY = "bambao.connlog";
const MAX = 300;

export interface ConnLogEntry {
	t: string;
	label: string;
	event: string;
	data?: Record<string, string | number | boolean | undefined>;
}

let buffer: ConnLogEntry[] | undefined;

function load(): ConnLogEntry[] {
	if (buffer) return buffer;
	try {
		const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
		buffer = Array.isArray(raw) ? (raw as ConnLogEntry[]) : [];
	} catch {
		buffer = [];
	}
	return buffer;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleSave(): void {
	if (saveTimer) return;
	saveTimer = setTimeout(() => {
		saveTimer = undefined;
		try {
			localStorage.setItem(KEY, JSON.stringify(load()));
		} catch {}
	}, 500);
}

/** Host and path only, so a token in the query string never reaches the log. */
export function safeUrl(url: string): string {
	try {
		const u = new URL(url);
		return `${u.protocol}//${u.host}${u.pathname}`;
	} catch {
		return "(invalid url)";
	}
}

export function logConn(label: string, event: string, data?: ConnLogEntry["data"]): void {
	const list = load();
	list.push({ t: new Date().toISOString(), label, event, ...(data ? { data } : {}) });
	if (list.length > MAX) list.splice(0, list.length - MAX);
	scheduleSave();
}

export function readConnLog(): ConnLogEntry[] {
	return [...load()];
}

if (typeof window !== "undefined") {
	(window as unknown as { __bambaoConnLog?: () => string }).__bambaoConnLog = () => JSON.stringify(readConnLog());
	// Flush on the way out so the last events before a freeze or close are not lost to the debounce.
	window.addEventListener("pagehide", () => {
		try {
			localStorage.setItem(KEY, JSON.stringify(load()));
		} catch {}
	});
}
