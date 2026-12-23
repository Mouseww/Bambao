// Browsers (and the desktop web view) refuse to connect to some ports, whatever listens there. A server on a system-chosen port can
// land on one: Windows machines with Hyper-V, WSL or Docker often hand out ports from 1024 up. It then runs fine but is unreachable.
import type { Server } from "node:http";

/** The "bad ports" of the Fetch standard from 1024 up; the system never hands out lower ones. */
const BLOCKED = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

export function isBlockedPort(port: number): boolean {
	return BLOCKED.has(port);
}

/** Listens and reports the port. A system-chosen port (not the one asked for) that browsers block is given back and another one taken. */
export function listenReachable(server: Server, port: number, host: string, onReady: (port: number) => void, blocked: (port: number) => boolean = isBlockedPort): void {
	const onListening = (): void => {
		const address = server.address();
		const actual = address && typeof address === "object" ? address.port : port;
		if (actual !== port && blocked(actual)) {
			server.close(() => server.listen(0, host));
			return;
		}
		server.off("listening", onListening);
		onReady(actual);
	};
	server.on("listening", onListening);
	server.listen(port, host);
}
