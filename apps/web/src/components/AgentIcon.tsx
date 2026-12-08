import antigravity from "@lobehub/icons-static-svg/icons/antigravity-color.svg?url";
import claudeCode from "@lobehub/icons-static-svg/icons/claudecode-color.svg?url";
import codex from "@lobehub/icons-static-svg/icons/codex.svg?url";
import goose from "@lobehub/icons-static-svg/icons/goose.svg?url";
import kimi from "@lobehub/icons-static-svg/icons/kimi-color.svg?url";
import opencode from "@lobehub/icons-static-svg/icons/opencode.svg?url";
import qwen from "@lobehub/icons-static-svg/icons/qwen-color.svg?url";
import clsx from "clsx";

/** Official marks (lobehub/lobe-icons, MIT). `mono` icons use currentColor, so they are drawn as a mask tinted with the text colour. */
type Icon = { src: string; mono?: boolean };
const ICONS: Record<string, Icon> = {
	"claude-code": { src: claudeCode },
	"claude-code-acp": { src: claudeCode },
	codex: { src: codex, mono: true },
	"codex-acp": { src: codex, mono: true },
	opencode: { src: opencode, mono: true },
	qwen: { src: qwen },
	goose: { src: goose, mono: true },
	kimi: { src: kimi },
	antigravity: { src: antigravity },
};

/** The official icon for an agent id (or its runtime kind), if there is one. */
export function agentIcon(id?: string, kind?: string): Icon | undefined {
	return (id && ICONS[id]) || (kind && ICONS[kind]) || undefined;
}

export function AgentIcon({ icon, className, dim }: { icon: Icon; className?: string; dim?: boolean }) {
	if (icon.mono) {
		const mask = `url("${icon.src}") center / contain no-repeat`;
		return <span aria-hidden className={clsx("inline-block bg-current", dim && "opacity-50", className)} style={{ mask, WebkitMask: mask }} />;
	}
	return <img src={icon.src} alt="" aria-hidden draggable={false} className={clsx(dim && "opacity-50 grayscale", className)} />;
}
