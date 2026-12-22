import { createElement, Fragment, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import { splitMarkdown } from "../src/lib/markdownBlocks.ts";

const parse = (text: string): ReactElement => createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, text);
const whole = (text: string): string => renderToStaticMarkup(parse(text));
/** The same way Markdown.tsx puts the pieces together. */
const pieces = (text: string): string =>
	renderToStaticMarkup(createElement(Fragment, null, ...splitMarkdown(text).map((block, i) => createElement(Fragment, { key: i }, i > 0 ? "\n" : null, parse(block)))));

/** Pieces that must never be cut wrongly, whatever follows them. */
const SAMPLES: Record<string, string> = {
	paragraphs: "One **bold**\nstill one.\n\nTwo `code`.\n\n\n\nThree.",
	headings: "# A\ntext\n\nSetext\n===\n\nAnother\n---\n\n---\n\nend",
	fence: "Before\n\n```ts\nconst a = 1;\n\nconst b = 2;\n\n# not a heading\n```\n\nAfter",
	fenceInFence: "````md\n```js\n\nx\n```\n\nstill code\n````\n\nAfter",
	tildeFence: "~~~\n```\n\na\n~~~\n\nAfter\n\n```\nb\n\nc\n```",
	indentedFence: "  ```\n  a\n\nb\n  ```\n\nAfter\n\nMore",
	notAClosingFence: "```\na\n\n``` js\n\nb\n```\n\nAfter",
	inlineTicks: "```not a fence``` here\n\nnext\n\n```\nreal\n\ncode\n```",
	unclosedFence: "Text\n\n```py\na = 1\n\nb = 2\n\nc = 3",
	looseList: "- a\n\n- b\n\n- c\n\nAfter",
	orderedList: "1. a\n\n2. b\n\n   more b\n\n3. c\n\nAfter\n\n4. new list",
	nestedList: "- a\n  - b\n\n    deep\n\n  back in a\n\nAfter\n\n* other\n* list",
	listFence: "1. Run\n\n   ```bash\n   ls\n\n   pwd\n   ```\n\n2. Then\n\n   ```\n   x\n   ```\n\nAfter\n\n```\ntop\n\ncode\n```\n\nEnd",
	fenceOnMarkerLine: "- ```js\n  a\n\n  b\n  ```\n\nAfter\n\n```\nc\n\nd\n```\n\nEnd",
	listEndedByFence: "- a\n```\nx\n\n- y\n\nz\n```\n\nAfter",
	shallowFenceAfterList: "- a\n\n ```\n x\n\ny\n ```\n\nAfter",
	unclosedListFence: "- a\n\n  ```\n  code\n\nAfter\n\n```\nb\n\nc\n```",
	taskList: "- [ ] one\n- [x] two\n\nAfter",
	quote: "> a\n> ```\n> b\n\nAfter\n\n> c\n\n> d\n>\n> - e",
	table: "| a | b |\n|---|---|\n| 1 | 2 |\n\nAfter\n\n| c |\n|---|\n| ``` |\n\nEnd",
	indentedCode: "Text\n\n    code\n\n    more\n\nAfter\n\n\ttab code\n\nEnd",
	html: "Text\n\n<div>\n\nhi\n\n</div>\n\nAfter\n\n<!-- a\n\n# b\n\n-->\n\nEnd",
	definition: "See [the docs][d] first.\n\nMiddle\n\n[d]: https://example.com\n\nEnd",
	footnote: "Fact[^1].\n\nMiddle\n\n[^1]: Source\n\nEnd",
	crlf: "One\r\n\r\n```\r\na\r\n\r\nb\r\n```\r\n\r\nTwo\r\n\r\n- x\r\n\r\n- y\r\n\r\nEnd",
	blankWithSpaces: "One\n  \t\nTwo\n \n- a\n   \n- b\n\u00a0\nThree",
	emptyMarkers: "-\n\n- a\n\n1.\n\n2. b\n\nEnd",
	chinese: "## 标题\n\n说明 `代码`，**加粗**。\n\n1. 第一\n2. 第二\n\n结尾",
};

describe("splitMarkdown", () => {
	it("leaves out nothing but blank lines", () => {
		const written = (s: string): string[] => s.split(/[\r\n]+/).filter((l) => /[^ \t]/.test(l));
		for (const text of [...Object.values(SAMPLES), "", "\n\n", "\n\nx\n\n"]) expect(splitMarkdown(text).flatMap(written)).toEqual(written(text));
	});

	it.each(Object.entries(SAMPLES))("renders %s the same as the whole text, at every point of the stream", (_name, text) => {
		for (let i = 0; i <= text.length; i++) expect(pieces(text.slice(0, i)), JSON.stringify(text.slice(0, i))).toBe(whole(text.slice(0, i)));
	});

	it("renders any two samples in a row the same as the whole text", () => {
		for (const [a, first] of Object.entries(SAMPLES)) {
			for (const [b, second] of Object.entries(SAMPLES)) {
				for (const gap of ["\n", "\n\n"]) expect(pieces(first + gap + second), `${a} + ${b}`).toBe(whole(first + gap + second));
			}
		}
	});

	it("renders random mixes of lines the same as the whole text", () => {
		const lines = ["", "", "", "text", "```", "```js", "  ```", "   ```", "~~~", "- a", "  - b", "    c", "  d", "1. e", "2. f", "   g", "> q", "> - r", "# h", "---", "===", "| a |", "|---|", "    code", "<div>", "</div>", "* * *", "-", "+ i", "10) j", "**k**", "\tm", "````"];
		// A fixed seed: a failure can be reproduced.
		let seed = 20261222;
		const next = (n: number): number => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return Math.floor((seed / 2147483648) * n);
		};
		for (let round = 0; round < 4000; round++) {
			const text = Array.from({ length: 3 + next(12) }, () => lines[next(lines.length)] ?? "").join("\n");
			expect(pieces(text), JSON.stringify(text)).toBe(whole(text));
		}
	}, 120_000);

	it("cuts an ordinary reply into its blocks", () => {
		expect(splitMarkdown("# A\n\ntext\n\n```\na\n\nb\n```\n\n- x\n- y\n\nend")).toEqual(["# A", "text", "```\na\n\nb\n```", "- x\n- y", "end"]);
	});

	it("keeps the finished blocks unchanged while the text grows, so they are not parsed again", () => {
		const text = SAMPLES.listFence ?? "";
		const full = `${text}\n\nOne\n\nTwo\n\n`;
		const settled = splitMarkdown(full).slice(0, -1);
		expect(splitMarkdown(`${full}Three\n\n\`\`\`\nfour`).slice(0, settled.length)).toEqual(settled);
	});

	it("keeps the text whole when a definition anywhere could change another block", () => {
		expect(splitMarkdown("a [x]\n\nb\n\n[x]: /u")).toHaveLength(1);
		// Inside a code block the same characters are only code.
		expect(splitMarkdown("a\n\n```ts\ntype A = { [k: string]: number };\n```\n\nb")).toHaveLength(3);
	});
});
