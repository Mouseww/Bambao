/** Small file writers for exports done in the browser: a ZIP (stored, no compression) and a PDF of JPEG pages. */

const TABLE = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[n] = c >>> 0;
	}
	return t;
})();

export function crc32(data: Uint8Array): number {
	let c = 0xffffffff;
	for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();

function concat(parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

/** Fixed time so the same files always give the same bytes. */
const DOS_TIME = 0;
const DOS_DATE = (2026 - 1980) * 512 + 1 * 32 + 1;

export function makeZip(files: { name: string; data: Uint8Array }[]): Uint8Array {
	const chunks: Uint8Array[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;
	for (const f of files) {
		const name = enc.encode(f.name);
		const crc = crc32(f.data);
		const local = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034b50, true);
		local.setUint16(4, 20, true);
		local.setUint16(6, 0x0800, true); // UTF-8 names
		local.setUint16(8, 0, true); // stored
		local.setUint16(10, DOS_TIME, true);
		local.setUint16(12, DOS_DATE, true);
		local.setUint32(14, crc, true);
		local.setUint32(18, f.data.length, true);
		local.setUint32(22, f.data.length, true);
		local.setUint16(26, name.length, true);
		const localBytes = new Uint8Array(local.buffer);
		chunks.push(localBytes, name, f.data);

		const c = new DataView(new ArrayBuffer(46));
		c.setUint32(0, 0x02014b50, true);
		c.setUint16(4, 20, true);
		c.setUint16(6, 20, true);
		c.setUint16(8, 0x0800, true);
		c.setUint16(10, 0, true);
		c.setUint16(12, DOS_TIME, true);
		c.setUint16(14, DOS_DATE, true);
		c.setUint32(16, crc, true);
		c.setUint32(20, f.data.length, true);
		c.setUint32(24, f.data.length, true);
		c.setUint16(28, name.length, true);
		c.setUint32(42, offset, true);
		central.push(new Uint8Array(c.buffer), name);
		offset += 30 + name.length + f.data.length;
	}
	const dir = concat(central);
	const end = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054b50, true);
	end.setUint16(8, files.length, true);
	end.setUint16(10, files.length, true);
	end.setUint32(12, dir.length, true);
	end.setUint32(16, offset, true);
	return concat([...chunks, dir, new Uint8Array(end.buffer)]);
}

/** A PDF with one JPEG per page; each page is `width` points wide and as tall as its picture needs. */
export function makePdf(pages: { jpeg: Uint8Array; width: number; height: number }[], pageWidth = 595): Uint8Array {
	if (!pages.length) throw new Error("没有页");
	const parts: Uint8Array[] = [];
	const offsets: number[] = [];
	let size = 0;
	const push = (b: Uint8Array | string) => {
		const bytes = typeof b === "string" ? enc.encode(b) : b;
		parts.push(bytes);
		size += bytes.length;
	};
	const begin = (n: number) => {
		offsets[n] = size;
		push(`${n} 0 obj\n`);
	};
	push("%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n");
	// 1 catalog, 2 page tree, then three objects per page: page, content, image.
	begin(1);
	push("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
	begin(2);
	push(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}] >>\nendobj\n`);
	pages.forEach((p, i) => {
		const h = Math.round((pageWidth * p.height) / p.width);
		const pg = 3 + i * 3;
		begin(pg);
		push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${h}] /Resources << /XObject << /Im${i} ${pg + 2} 0 R >> >> /Contents ${pg + 1} 0 R >>\nendobj\n`);
		const content = `q ${pageWidth} 0 0 ${h} 0 0 cm /Im${i} Do Q`;
		begin(pg + 1);
		push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);
		begin(pg + 2);
		push(`<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`);
		push(p.jpeg);
		push("\nendstream\nendobj\n");
	});
	const count = 3 + pages.length * 3;
	const xref = size;
	push(`xref\n0 ${count}\n0000000000 65535 f \n`);
	for (let n = 1; n < count; n++) push(`${String(offsets[n]).padStart(10, "0")} 00000 n \n`);
	push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
	return concat(parts);
}
