/** Shell snippets and parsers for managing a remote Linux machine's files over plain `ssh` (no SFTP, no extra software). */

export interface RemoteEntry {
	name: string;
	path: string;
	dir: boolean;
	link: boolean;
	size: number;
	/** Seconds since the epoch. */
	mtime: number;
}

export interface RemoteListing {
	/** The resolved absolute folder. */
	path: string;
	entries: RemoteEntry[];
	truncated: boolean;
}

export const MAX_LIST = 2000;
/** Largest file the editor loads or saves. */
export const MAX_FILE = 2 * 1024 * 1024;

/** Single-quotes a value for a POSIX shell. */
export function q(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function checkPath(p: string): string {
	if (typeof p !== "string" || p === "" || p.includes("\0")) throw new Error("路径无效");
	if (!p.startsWith("/") && p !== "~" && !p.startsWith("~/")) throw new Error("需要绝对路径");
	return p;
}

/** `~` only means something to the remote shell when it is outside quotes. */
function target(p: string): string {
	checkPath(p);
	if (p === "~") return '"$HOME"';
	if (p.startsWith("~/")) return `"$HOME"/${q(p.slice(2))}`;
	return q(p);
}

/** Paths that must never be removed or replaced, whatever the caller says. */
function guardRoot(p: string): void {
	const clean = p.replace(/\/+/g, "/").replace(/\/$/, "");
	if (clean === "" || clean === "~" || clean === "/." || clean === "/..") throw new Error("不能操作根目录或主目录");
}

/** Lists a folder: first line is its real path, then NUL separated `type<TAB>size<TAB>mtime<TAB>name` records. */
export function listCommand(path: string): string {
	const dir = path === "" ? '"$HOME"' : target(path);
	return [
		`cd -- ${dir} 2>/dev/null || { echo "目录不存在或无权访问" >&2; exit 2; }`,
		"pwd -P",
		// %y is the entry's own type, %Y what a link points at ('?' if broken, 'N' if missing).
		`LC_ALL=C find . -mindepth 1 -maxdepth 1 -printf '%y%Y\\t%s\\t%T@\\t%f\\0'`,
	].join("\n");
}

export function parseListing(stdout: string): RemoteListing {
	const nl = stdout.indexOf("\n");
	const base = (nl < 0 ? stdout : stdout.slice(0, nl)).trim();
	const body = nl < 0 ? "" : stdout.slice(nl + 1);
	const entries: RemoteEntry[] = [];
	let count = 0;
	for (const rec of body.split("\0")) {
		if (!rec) continue;
		count++;
		if (entries.length >= MAX_LIST) continue;
		const [kind = "", size = "0", mtime = "0", ...rest] = rec.split("\t");
		const name = rest.join("\t");
		if (!name) continue;
		const link = kind[0] === "l";
		// A link counts as a folder when what it points at is one.
		const dir = link ? kind[1] === "d" : kind[0] === "d";
		entries.push({
			name,
			path: `${base === "/" ? "" : base}/${name}`,
			dir,
			link,
			size: dir ? 0 : Number(size) || 0,
			mtime: Math.floor(Number(mtime)) || 0,
		});
	}
	entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
	return { path: base, entries, truncated: count > MAX_LIST };
}

/** Prints `size` on the first line and, when the file is small enough, its content as base64 on the second. */
export function readCommand(path: string): string {
	const f = target(path);
	return [
		`f=${f}`,
		`[ -f "$f" ] || { echo "不是文件或不存在" >&2; exit 2; }`,
		`[ -r "$f" ] || { echo "没有读取权限" >&2; exit 2; }`,
		`s=$(wc -c < "$f")`,
		`echo "$s"`,
		`if [ "$s" -le ${MAX_FILE} ]; then base64 < "$f" | tr -d '\\n'; echo; fi`,
	].join("\n");
}

export function parseRead(stdout: string): { size: number; data?: Buffer } {
	const [first = "", second = ""] = stdout.split("\n");
	const size = Number(first.trim());
	if (!Number.isFinite(size)) throw new Error("读取失败");
	if (size > MAX_FILE) return { size };
	return { size, data: Buffer.from(second.trim(), "base64") };
}

/** Content arrives on stdin. `create` refuses to overwrite a file that is already there. */
export function writeCommand(path: string, create: boolean): string {
	const f = target(path);
	guardRoot(path);
	return [`f=${f}`, `[ -d "$f" ] && { echo "目标是文件夹" >&2; exit 2; }`, create ? '( set -C; cat > "$f" )' : 'cat > "$f"'].join("\n");
}

export function mkdirCommand(path: string): string {
	guardRoot(path);
	return `mkdir -- ${target(path)}`;
}

export function removeCommand(path: string, recursive: boolean): string {
	guardRoot(path);
	return `${recursive ? "rm -rf" : "rm -f"} -- ${target(path)}`;
}

/** Never replaces an existing target. */
export function moveCommand(from: string, to: string): string {
	guardRoot(from);
	guardRoot(to);
	return `t=${target(to)}; [ -e "$t" ] && { echo "目标已存在" >&2; exit 2; }; mv -- ${target(from)} "$t"`;
}
