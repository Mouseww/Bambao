import { PERMISSION_MODES } from "@bambao/protocol";
import type { RuntimeCapabilities } from "../types.ts";

/** Custom entry that stores the chat's context mode in the transcript; the newest one on the branch wins. */
export const CONTEXT_MODE_ENTRY = "bambao.contextMode";

/** PI supports everything the interface can express. */
export const PI_CAPABILITIES: RuntimeCapabilities = {
	steering: true,
	followUpQueue: true,
	compaction: "manual+auto",
	fork: true,
	treeNavigation: true,
	rewind: true,
	deleteMessage: true,
	thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh"],
	images: true,
	liveToolListChange: true,
	systemPromptReplace: "live",
	contextBreakdown: true,
	permissionModes: [...PERMISSION_MODES],
	nativeTools: ["exec", "read", "edit", "write", "search"],
	// PI owns its transcript, so the model can be handed its own context to edit (FreeHand).
	contextModes: ["auto", "freehand"],
};
