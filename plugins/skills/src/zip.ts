// A small, defensive .zip reader (stored + deflate) on node:zlib, so importing a skill archive needs no extra dependency.
// Archives are untrusted: every limit is checked against the declared sizes before anything is inflated.
import { inflateRawSync } from "node:zlib";

export interface ZipFile {
	/** Forward-slash path inside the archive, already checked to stay inside it. */
	path: string;
	data: Buffer;
}

export const ZIP_LIMITS = { entries: 2000, fileBytes: 20 * 1024 * 1024, totalBytes: 50 * 1024 * 1024 } as const;

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** Normalises an archive path; returns undefined for entries that must be ignored and throws for traversal attempts. */
export function safeEntryPath(raw: string): string | undefined {
	const p = raw.replace(/\\/g, "/");
	if (p.endsWith("/")) return undefined;
	if (/^([a-zA-Z]:|\/)/.test(p) || p.includes("\0")) throw new Error(`压缩包含有不安全的路径：${raw}`);
	const parts = p.split("/").filter((s) => s !== "" && s !== ".");
	if (parts.includes("..")) throw new Error(`压缩包含有不安全的路径：${raw}`);
	if (parts.length === 0 || parts[0] === "__MACOSX" || parts.some((s) => s === ".DS_Store")) return undefined;
	return parts.join("/");
}

export function readZip(buf: Buffer): ZipFile[] {
	let eocd = -1;
	for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
		if (buf.readUInt32LE(i) === EOCD) {
			eocd = i;
			break;
		}
	}
	if (eocd < 0) throw new Error("不是有效的 zip 压缩包");
	const count = buf.readUInt16LE(eocd + 10);
	let pos = buf.readUInt32LE(eocd + 16);
	if (count === 0xffff || pos === 0xffffffff) throw new Error("不支持 zip64 压缩包");
	if (count > ZIP_LIMITS.entries) throw new Error(`压缩包文件过多（上限 ${ZIP_LIMITS.entries} 个）`);

	const files: ZipFile[] = [];
	let total = 0;
	for (let n = 0; n < count; n++) {
		if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== CENTRAL) throw new Error("压缩包目录已损坏");
		const flags = buf.readUInt16LE(pos + 8);
		const method = buf.readUInt16LE(pos + 10);
		const compSize = buf.readUInt32LE(pos + 20);
		const size = buf.readUInt32LE(pos + 24);
		const nameLen = buf.readUInt16LE(pos + 28);
		const extraLen = buf.readUInt16LE(pos + 30);
		const commentLen = buf.readUInt16LE(pos + 32);
		const local = buf.readUInt32LE(pos + 42);
		const name = buf.toString("utf8", pos + 46, pos + 46 + nameLen);
		pos += 46 + nameLen + extraLen + commentLen;

		const path = safeEntryPath(name);
		if (!path) continue;
		if (flags & 1) throw new Error("不支持加密的压缩包");
		if (size > ZIP_LIMITS.fileBytes) throw new Error(`压缩包内文件过大：${path}（上限 20MB）`);
		total += size;
		if (total > ZIP_LIMITS.totalBytes) throw new Error("压缩包解压后过大（上限 50MB）");
		if (local + 30 > buf.length || buf.readUInt32LE(local) !== LOCAL) throw new Error("压缩包已损坏");
		const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
		const raw = buf.subarray(start, start + compSize);
		if (raw.length !== compSize) throw new Error("压缩包已损坏");
		let data: Buffer;
		if (method === 0) data = Buffer.from(raw);
		else if (method === 8) data = inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) });
		else throw new Error(`不支持的压缩方式（${method}）：${path}`);
		if (data.length !== size) throw new Error(`文件大小不符：${path}`);
		files.push({ path, data });
	}
	return files;
}
