// Names the project's own check for the files a run changed, so the done gate can ask for something concrete.
// The harness never runs it: the model does, through the shell tool, under the chat's permissions.
import { readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, parse, resolve } from "node:path";

/** Shell commands that count as having checked the work. */
const CHECK_PATTERN = /\b(test|tests|tsc|typecheck|type-check|lint|eslint|build|vitest|jest|mocha|pytest|unittest|cargo\s+(check|test|build|clippy)|go\s+(test|build|vet)|mvn|gradle|dotnet\s+(build|test)|ruff|mypy|pyright)\b/i;

export const isCheckCommand = (command: string): boolean => CHECK_PATTERN.test(command);

const SCRIPT_ORDER = ["typecheck", "check", "test", "lint"] as const;

const exists = async (path: string): Promise<boolean> => {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
};

const LOCK_FILES = [
	["pnpm-lock.yaml", "pnpm"],
	["yarn.lock", "yarn"],
	["bun.lockb", "bun"],
	["package-lock.json", "npm run"],
] as const;

/** From the nearest lock file upwards: in a monorepo it sits at the root, not next to the package. */
async function packageManager(dir: string): Promise<string> {
	for (let at = dir; ; at = dirname(at)) {
		for (const [file, pm] of LOCK_FILES) if (await exists(resolve(at, file))) return pm;
		if (dirname(at) === at) return "npm run";
	}
}

async function scriptCommand(dir: string): Promise<string | undefined> {
	try {
		const pkg = JSON.parse(await readFile(resolve(dir, "package.json"), "utf8")) as { scripts?: Record<string, unknown> };
		const name = SCRIPT_ORDER.find((s) => typeof pkg.scripts?.[s] === "string");
		if (!name) return undefined;
		const pm = await packageManager(dir);
		return pm === "npm run" && name === "test" ? "npm test" : `${pm} ${name}`;
	} catch {
		return undefined;
	}
}

async function commandIn(dir: string): Promise<string | undefined> {
	const fromScripts = await scriptCommand(dir);
	if (fromScripts) return fromScripts;
	if (await exists(resolve(dir, "Cargo.toml"))) return "cargo check";
	if (await exists(resolve(dir, "go.mod"))) return "go vet ./...";
	if (await exists(resolve(dir, "pyproject.toml"))) return "pytest";
	return undefined;
}

/**
 * The first check found walking up from the first changed file, stopping at `cwd`; `dir` says where to run it. Undefined when the project has none we recognise.
 */
export async function detectCheckCommand(changed: readonly string[], cwd: string): Promise<{ command: string; dir: string } | undefined> {
	const start = changed[0] ? dirname(isAbsolute(changed[0]) ? changed[0] : resolve(cwd, changed[0])) : resolve(cwd);
	const root = parse(start).root;
	const top = resolve(cwd);
	let dir = start;
	for (;;) {
		const command = await commandIn(dir);
		if (command) return { command, dir };
		if (dir === top || dir === root) break;
		const up = dirname(dir);
		if (up === dir) break;
		dir = up;
	}
	return undefined;
}
