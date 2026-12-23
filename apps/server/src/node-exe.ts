// On Windows the desktop shell runs this server through a copy of node.exe with a name of its own, so that `taskkill /IM node.exe` does
// not end it. Everything started from here, and the npm that sits beside node.exe, still goes by the real one.
import { existsSync } from "node:fs";

const real = process.env.BAMBAO_NODE_EXE;
delete process.env.BAMBAO_NODE_EXE;
if (real && existsSync(real)) process.execPath = real;
