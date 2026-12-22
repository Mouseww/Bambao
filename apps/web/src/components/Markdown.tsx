import { Check, Copy } from "lucide-react";
import { createContext, Fragment, isValidElement, memo, useContext, useDeferredValue, useEffect, useMemo, useState, type ReactNode } from "react";
import type { ImageContent } from "@bambao/protocol";
import { copyToClipboard } from "../lib/clipboard.ts";
import { toast, useStore } from "../lib/store.ts";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { fileLinkPath, loadPicture, looksLikeFilePath } from "../lib/download.ts";
import { splitMarkdown } from "../lib/markdownBlocks.ts";
import { ImageThumb } from "./ImageStrip.tsx";
import { FileLink, PathCode } from "./FileDownloadButton.tsx";

function textOf(node: ReactNode): string {
	if (node == null || typeof node === "boolean") return "";
	if (typeof node === "string" || typeof node === "number") return String(node);
	if (Array.isArray(node)) return node.map(textOf).join("");
	if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
	return "";
}

function CodeBlock({ children, ...rest }: React.ComponentPropsWithoutRef<"pre"> & { node?: unknown }) {
	const [done, setDone] = useState(false);
	const { node: _node, ...pre } = rest;
	const copy = async () => {
		try {
			await copyToClipboard(textOf(children).replace(/\n$/, ""));
			setDone(true);
			setTimeout(() => setDone(false), 1500);
		} catch (err) {
			toast(err instanceof Error ? err.message : String(err), "error");
		}
	};
	return (
		<div className="group/code relative min-w-0 max-w-full">
			<button type="button" onClick={() => void copy()} title="Copy" aria-label="Copy" className="absolute top-2 right-2 z-10 grid size-7 place-items-center rounded-md bg-ink-800/80 text-ink-300 hover:text-ink-100">
				{done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
			</button>
			<pre {...pre}>{children}</pre>
		</div>
	);
}

/** An image written as `![x](/path/shot.png)` points at a file on the server: it is read through the conversation and shown, with the file link as the fallback. */
function LocalImage({ path, alt }: { path: string; alt: string }) {
	const sessionId = useStore((s) => s.session?.id);
	const [picture, setPicture] = useState<ImageContent | null | undefined>(undefined);
	useEffect(() => {
		if (!sessionId) return;
		let alive = true;
		void loadPicture(sessionId, path).then((img) => alive && setPicture(img ?? null));
		return () => {
			alive = false;
		};
	}, [sessionId, path]);
	if (picture) return <ImageThumb image={picture} />;
	if (picture === null) return <FileLink path={path}>{alt || path}</FileLink>;
	return <span className="my-1 block h-24 w-40 animate-pulse rounded-xl border border-ink-700 bg-ink-900" role="status" />;
}

/** Something to put at the end of the last line of the text (the FreeHand mark); the Markdown below reads it from here. */
export const TrailingContext = createContext<ReactNode>(null);

/** Where the text ends within the block being rendered (-1 when it goes on after it), so the paragraph that ends there knows it is the last one. */
const TextEndContext = createContext(-1);

function Paragraph({ children, node, ...rest }: React.ComponentPropsWithoutRef<"p"> & { node?: { position?: { end?: { offset?: number } } } }) {
	const trailing = useContext(TrailingContext);
	const end = useContext(TextEndContext);
	const last = trailing != null && node?.position?.end?.offset === end;
	return (
		<p {...rest}>
			{children}
			{last && <span data-trailing-mark> {trailing}</span>}
		</p>
	);
}

/** Inline code naming a file gets a download button once the server confirms the file is there; blocks and other code stay as they are. */
const components = {
	pre: CodeBlock,
	p: Paragraph,
	// A link to a file on the server opens its preview; web links stay links (opened outside the app by links.ts).
	a({ href, children, node: _node, ...rest }: React.ComponentPropsWithoutRef<"a"> & { node?: unknown }) {
		const path = fileLinkPath(href);
		if (path) return <FileLink path={path}>{children}</FileLink>;
		return (
			<a href={href} {...rest}>
				{children}
			</a>
		);
	},
	img({ src, alt, node: _node, ...rest }: React.ComponentPropsWithoutRef<"img"> & { node?: unknown }) {
		const path = typeof src === "string" ? fileLinkPath(src) : null;
		if (path) return <LocalImage path={path} alt={alt ?? ""} />;
		return <img src={src} alt={alt} {...rest} />;
	},
	code({ className, children, node: _node, ...rest }: React.ComponentPropsWithoutRef<"code"> & { node?: unknown }) {
		const text = typeof children === "string" ? children : "";
		if (!className && text && !/[\r\n]/.test(text) && looksLikeFilePath(text)) return <PathCode path={text}>{children}</PathCode>;
		return (
			<code className={className} {...rest}>
				{children}
			</code>
		);
	},
};

/** The default filter drops `C:\...` and `file:` targets as unsafe schemes; keep file paths for FileLink. */
const urlTransform = (url: string): string => (fileLinkPath(url) ? url : defaultUrlTransform(url));

const remarkPlugins = [remarkGfm];
// Unlabeled code blocks get their language detected, so every code block is coloured.
const rehypeFinished = [[rehypeHighlight, { detect: true, ignoreMissing: true }]] as Parameters<typeof ReactMarkdown>[0]["rehypePlugins"];
// While a reply streams its last block is parsed again on every frame; trying every language on a growing unlabeled block is
// the most expensive part of that, so detection waits until the block is done (labeled blocks are coloured meanwhile).
const rehypeLive = [[rehypeHighlight, { detect: false, ignoreMissing: true }]] as Parameters<typeof ReactMarkdown>[0]["rehypePlugins"];

/** One piece of the text. Memoized: the finished pieces of a streaming reply are not parsed again when it grows. */
const Block = memo(function Block({ text, live, end }: { text: string; live: boolean; end: number }) {
	return (
		<TextEndContext.Provider value={end}>
			<ReactMarkdown components={components} urlTransform={urlTransform} remarkPlugins={remarkPlugins} rehypePlugins={live ? rehypeLive : rehypeFinished}>
				{text}
			</ReactMarkdown>
		</TextEndContext.Provider>
	);
});

/**
 * `live`: the text is still being written. The parse then runs as a deferred render, so typing, scrolling and clicks are
 * never held up behind it; it simply catches up with the latest text a frame later.
 */
export const Markdown = memo(function Markdown({ text, live = false }: { text: string; live?: boolean }) {
	const deferred = useDeferredValue(text);
	const source = live ? deferred : text;
	const blocks = useMemo(() => splitMarkdown(source), [source]);
	const last = blocks.length - 1;
	return (
		<div className="prose-forge">
			{blocks.map((block, i) => (
				// Blocks are only ever added at the end while a text grows, so the position identifies them.
				<Fragment key={i}>
					{i > 0 && "\n"}
					<Block text={block} live={live && i === last} end={i === last ? block.trimEnd().length : -1} />
				</Fragment>
			))}
		</div>
	);
});
