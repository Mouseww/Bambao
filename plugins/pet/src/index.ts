import { definePlugin } from "@bambao/plugin-sdk";

/**
 * Desktop pet. The host does nothing here; this plugin is the switch. While it is loaded the desktop app opens a small
 * transparent always-on-top window (see apps/web/src/components/PetApp.tsx) that shows a girl in a panda onesie reacting to
 * what the agent is doing. Its on/off state lives in the server config, so turning it off closes the window.
 * Design: docs/desktop-pet.md.
 */
export default definePlugin({
	name: "pet",
	version: "0.1.0",
	optional: true,
	setup(ctx) {
		ctx.log.info("desktop pet is on");
	},
});
