// Entry of the desktop server bundle. The installer carries neither the PI agent (@earendil-works/*, an optional agent engine
// like Claude Code or Codex; the desktop shell installs it and sets BAMBAO_PI_DIR) nor the big optional packages (LanceDB, the
// Claude Agent SDK; the server installs them into <home>/packages on demand). This launcher lets the server import them from
// those folders. The server itself is ./app.js.
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { register } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const home = process.env.BAMBAO_HOME || join(homedir(), ".bambao");
const piDir = process.env.BAMBAO_PI_DIR || join(home, "pi-agent");
const piMarker = join(piDir, "node_modules", "@earendil-works", "pi-coding-agent", "package.json");

const here = fileURLToPath(new URL(".", import.meta.url));
const packagesDir = join(home, "packages");
const nodeModules = join(here, "node_modules");

/** Folders whose packages the server may import: the PI agent's and every optional package installed into <home>/packages. */
function optionalRoots() {
	const roots = [];
	if (existsSync(piMarker)) roots.push(join(piDir, "node_modules"));
	try {
		for (const e of readdirSync(packagesDir, { withFileTypes: true })) {
			const nm = join(packagesDir, e.name, "node_modules");
			if (e.isDirectory() && existsSync(nm)) roots.push(nm);
		}
	} catch {
		// No folder yet: nothing is installed.
	}
	return roots;
}

function link(from, to) {
	let st;
	try {
		st = lstatSync(to);
	} catch {
		st = undefined;
	}
	if (st) {
		if (existsSync(to) || !st.isSymbolicLink()) return; // present (ours or the server's own): keep
		rmSync(to, { force: true }); // dangling link of an uninstalled package
	}
	symlinkSync(from, to, "junction");
}

/**
 * Makes those packages resolvable by Node itself, as links in the server's node_modules (a name the server carries wins,
 * like the old resolve fallback). Resolution hooks do the same job but run on every import, which made starting the
 * server and loading the PI agent 3-5 times slower. Returns false when the folder cannot be written.
 */
function linkOptionalPackages() {
	try {
		mkdirSync(nodeModules, { recursive: true });
		for (const root of optionalRoots()) {
			for (const name of readdirSync(root)) {
				if (name.startsWith(".")) continue;
				const from = join(root, name);
				if (!name.startsWith("@")) {
					link(from, join(nodeModules, name));
					continue;
				}
				const scope = join(nodeModules, name);
				if (!existsSync(scope)) {
					link(from, scope);
					continue;
				}
				if (lstatSync(scope).isSymbolicLink()) continue; // another folder's whole scope: its packages are the ones in it
				for (const pkg of readdirSync(from)) link(join(from, pkg), join(scope, pkg));
			}
		}
		return true;
	} catch {
		return false;
	}
}

if (linkOptionalPackages()) {
	// A package installed while the server runs shows up without a restart.
	setInterval(linkOptionalPackages, 10_000).unref();
} else {
	register("./pi-hooks.mjs", {
		parentURL: import.meta.url,
		data: { packagesDir, piParent: existsSync(piMarker) ? pathToFileURL(join(piDir, "index.js")).href : undefined },
	});
}

// The server treats the PI agent as optional: without it only the other agent runtimes are available.
await import("./app.js");
