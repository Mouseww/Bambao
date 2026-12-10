import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { readJson, writeJsonAtomic } from "../fsx.ts";

export interface PublishRecord {
	id: string;
	platform: "wechat-mp" | "fanqie";
	/** What was sent: a chapter number or a note. */
	chapter?: number;
	title: string;
	mode: "draft" | "fill";
	result: "ok" | "failed";
	detail?: string;
	at: number;
}

const file = (workDir: string) => join(workDir, "publish", "records.json");
const locks = new Map<string, Promise<unknown>>();

export const listRecords = (workDir: string) => readJson<PublishRecord[]>(file(workDir), () => []);

export function addRecord(workDir: string, r: Omit<PublishRecord, "id" | "at">): Promise<PublishRecord> {
	const prev = locks.get(workDir) ?? Promise.resolve();
	const run = async () => {
		const all = await listRecords(workDir);
		const rec: PublishRecord = { ...r, id: randomBytes(4).toString("hex"), at: Date.now() };
		await writeJsonAtomic(file(workDir), [rec, ...all].slice(0, 500));
		return rec;
	};
	const out = prev.then(run, run);
	locks.set(workDir, out.catch(() => undefined));
	return out;
}

/** The last time this chapter went to this platform without failing, if ever. */
export const lastSent = (records: PublishRecord[], platform: PublishRecord["platform"], chapter: number): PublishRecord | undefined => records.find((r) => r.platform === platform && r.chapter === chapter && r.result === "ok");
