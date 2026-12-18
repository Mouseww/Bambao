// A short lesson in searching sensibly, added to the system prompt of PI chats and subagents. Models tend to run
// `grep -r` / `find .` / `Get-ChildItem -Recurse` from the project root and sit through minutes of walking node_modules.
import type { InlineExtension } from "@earendil-works/pi-coding-agent";

export const SEARCH_SECTION_NAME = "search_habits";

export const SEARCH_SECTION = `# Searching the project
Do not start a search by sweeping the whole tree. First look at the top level (one \`ls\` of the project root, or of the folder you were pointed at) and decide where the answer can be. Then search only there.
- Leave out folders that hold installed dependencies, build output, caches or version-control data: node_modules, .pnpm-store, vendor, bower_components, site-packages, .venv/venv, target, dist, build, out, .next, .nuxt, .turbo, .cache, coverage, __pycache__, .gradle, Pods, bin/obj, .git. Judge by what is inside, not only by the name: in a monorepo \`packages/\` or \`apps/\` hold the project's own source and belong in the search. \`.gitignore\` tells you which folders are generated.
- Search a dependency only when the task is about it, and then only its own folder (node_modules/<name>), never the whole node_modules.
- Prefer the \`grep\`/\`find\` tools and \`rg\`, which skip ignored files. With plain shell tools exclude the big folders explicitly (\`grep -rn --exclude-dir=node_modules --exclude-dir=.git ...\`), or search only tracked files (\`git grep\`, \`git ls-files\`). Avoid \`Get-ChildItem -Recurse\` and \`find .\` on a project root.
- Look for a file by name first, then search inside the few folders or files that matched. If a search runs for more than a few seconds with nothing to show, stop it and narrow the scope; do not wait it out.
- Independent searches go together in one \`batch\` call.`;

/** Adds the section on every turn. It is plain text, so it is the same for any model. */
export function searchHabitsExtension(): InlineExtension {
	return {
		name: "bambao:search-habits",
		factory: (pi) => {
			pi.on("before_agent_start", (event) => {
				event.systemPromptOptions.sections[SEARCH_SECTION_NAME] = SEARCH_SECTION;
			});
		},
	};
}
