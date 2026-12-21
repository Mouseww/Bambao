// One line per settled run in a JSONL file: enough to compare the harness before and after a change.
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

export interface RunMetrics {
	at: string;
	sessionId: string;
	model: string | undefined;
	editFails: number;
	readGuardBlocks: number;
	gateNudges: number;
	/** The gate asked for a check and the run still ended without one. */
	unverifiedFinish: boolean;
	scoutCalls: number;
	directReads: number;
	anchorInjected: boolean;
	toolSearchCalls: number;
	userCorrection: boolean;
}

/** A rough signal that the user is correcting the agent. Short phrases only; false positives are acceptable. */
const CORRECTION = /(不对|不是这个|不是我要|错了|跑偏|我说的是|理解错|别改|没让你|wrong|not what i|that's not|i said|i asked)/i;

export const isCorrection = (prompt: string): boolean => CORRECTION.test(prompt);

export async function appendMetrics(file: string, record: RunMetrics): Promise<void> {
	await mkdir(dirname(file), { recursive: true });
	await appendFile(file, `${JSON.stringify(record)}\n`, "utf8");
}
