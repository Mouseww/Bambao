// Wires the profile into the memory plugin: its store, the calls the settings page makes, and the text sent with each turn.
import { join } from "node:path";
import { createJsonStore, type PluginContext } from "@bambao/plugin-sdk";
import { PROFILE_SECTIONS, type ModelRef, type ProfileRun, type ProfileSection, type ProfileSettings, type ProfileView, type UserProfile } from "@bambao/protocol";
import { addUserLine, editLine, deleteLine, emptyProfile, renderProfile, setName, togglePin, undoChange, type LineError, type ProfileBlocked } from "./profile.ts";

export const MAX_RUNS = 50;

export interface ProfileState {
	profile: UserProfile;
	blocked: ProfileBlocked;
	runs: ProfileRun[];
	settings: ProfileSettings;
}

export const defaultSettings = (): ProfileSettings => ({ inject: true, learn: true, model: null, consent: null, consentModel: null });

const ERROR_TEXT: Record<LineError, string> = {
	invalid: "内容不能为空，也不能超过 120 字",
	secret: "内容疑似包含密钥或口令，没有保存",
	duplicate: "已经有这一条了",
	full: "这一块已满 12 条，先删掉一些再加",
};

const isSection = (value: unknown): value is ProfileSection => (PROFILE_SECTIONS as readonly unknown[]).includes(value);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

const isModelRef = (value: unknown): value is ModelRef => typeof value === "object" && value !== null && typeof (value as ModelRef).provider === "string" && typeof (value as ModelRef).id === "string";
export const modelKey = (m: ModelRef | null): string => (m ? `${m.provider}/${m.id}` : "bambao-default");

/** Whether the learner may read conversations right now: the user agreed to the model that is currently chosen. */
export function learnerAllowed(s: ProfileSettings): boolean {
	return s.learn && s.consent === "granted" && s.consentModel === modelKey(s.model);
}

export function viewOf(state: ProfileState): ProfileView {
	const s = state.settings;
	return { profile: state.profile, runs: state.runs, settings: s, consentPending: s.learn && !(s.consent === "granted" && s.consentModel === modelKey(s.model)) && s.consent !== "declined" };
}

export function setupProfile(ctx: PluginContext) {
	const store = createJsonStore<ProfileState>(join(ctx.dataDir, "profile.json"), () => ({
		profile: emptyProfile(new Date().toISOString()),
		blocked: { texts: [], removeIds: [] },
		runs: [],
		settings: defaultSettings(),
	}));
	const now = () => new Date().toISOString();

	/** Older files may lack newer fields; read through this so callers never see a gap. */
	const read = async (): Promise<ProfileState> => {
		const s = await store.read();
		return { ...s, settings: { ...defaultSettings(), ...s.settings }, blocked: s.blocked ?? { texts: [], removeIds: [] }, runs: s.runs ?? [] };
	};
	const write = (fn: (s: ProfileState) => ProfileState): Promise<ProfileState> => store.update((raw) => fn({ ...raw, settings: { ...defaultSettings(), ...raw.settings }, blocked: raw.blocked ?? { texts: [], removeIds: [] }, runs: raw.runs ?? [] }));
	const reply = async (): Promise<ProfileView> => viewOf(await read());

	ctx.context.provide(async () => {
		const state = await read();
		if (!state.settings.inject) return undefined;
		const body = renderProfile(state.profile, Date.now());
		return body ? { static: { sections: { user_profile: body } } } : undefined;
	});

	ctx.rpc("profile.get", reply);

	ctx.rpc("profile.addLine", async (params) => {
		const section = params.section;
		if (!isSection(section)) throw new Error("未知的分块");
		const source = params.source === "onboarding" ? "onboarding" : "user";
		let failure: LineError | undefined;
		await write((s) => {
			const r = addUserLine(s.profile, section, text(params.text), { source, pinned: params.pinned === true || source === "onboarding", now: now() });
			failure = r.error;
			return r.error ? s : { ...s, profile: r.profile };
		});
		if (failure) throw new Error(ERROR_TEXT[failure]);
		return reply();
	});

	ctx.rpc("profile.editLine", async (params) => {
		let failure: LineError | undefined;
		await write((s) => {
			const r = editLine(s.profile, text(params.id), text(params.text), now());
			failure = r.error;
			return r.error ? s : { ...s, profile: r.profile };
		});
		if (failure) throw new Error(ERROR_TEXT[failure]);
		return reply();
	});

	ctx.rpc("profile.togglePin", async (params) => {
		await write((s) => ({ ...s, profile: togglePin(s.profile, text(params.id), now()) }));
		return reply();
	});

	ctx.rpc("profile.deleteLine", async (params) => {
		await write((s) => ({ ...s, profile: deleteLine(s.profile, text(params.id), now()) }));
		return reply();
	});

	/** The browser keeps the user's name in its preferences; this keeps the server's copy in step so the model can use it. */
	ctx.rpc("profile.setName", async (params) => {
		await write((s) => ({ ...s, profile: setName(s.profile, text(params.name), now()) }));
		return null;
	});

	ctx.rpc("profile.undo", async (params) => {
		const runId = text(params.runId);
		const changeId = text(params.changeId);
		let found = false;
		await write((s) => {
			const run = s.runs.find((r) => r.id === runId);
			const change = run?.changes.find((c) => c.id === changeId);
			if (!run || !change || change.undone) return s;
			found = true;
			const undone = undoChange(s.profile, change, s.blocked, now());
			const runs = s.runs.map((r) => (r.id === runId ? { ...r, changes: r.changes.map((c) => (c.id === changeId ? { ...c, undone: true } : c)) } : r));
			return { ...s, profile: undone.profile, blocked: undone.blocked, runs };
		});
		if (!found) throw new Error("这条变更不存在或已经撤销");
		return reply();
	});

	ctx.rpc("profile.settings", async (params) => {
		await write((s) => {
			const next: ProfileSettings = { ...s.settings };
			if (typeof params.inject === "boolean") next.inject = params.inject;
			if (typeof params.learn === "boolean") next.learn = params.learn;
			if (params.model === null) next.model = null;
			else if (isModelRef(params.model)) next.model = { provider: params.model.provider, id: params.model.id };
			return { ...s, settings: next };
		});
		return reply();
	});

	/** The user's answer to the privacy question, for the model that is chosen right now. */
	ctx.rpc("profile.consent", async (params) => {
		const granted = params.granted === true;
		await write((s) => ({ ...s, settings: { ...s.settings, consent: granted ? "granted" : "declined", consentModel: granted ? modelKey(s.settings.model) : null, learn: granted ? s.settings.learn : false } }));
		return reply();
	});

	ctx.rpc("profile.clear", async () => {
		await write((s) => ({ ...s, profile: setName(emptyProfile(now()), s.profile.name ?? "", now()), blocked: { texts: [], removeIds: [] }, runs: [] }));
		return reply();
	});

	return { read, write, notify: () => ctx.notifyChanged() };
}
