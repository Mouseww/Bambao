// Where the in-process PI runtime reports non-fatal failures. Same shape as RuntimeServices["log"] (warn only), so a host
// can hand its own log in; without one, lines go to the console with the `[prometheus]` prefix like the rest of PI.

export interface PiLog {
	warn(message: string): void;
}

export const consoleLog: PiLog = { warn: (m) => console.warn(`[prometheus] ${m}`) };
