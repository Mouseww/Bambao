/** Shared shapes of the pet plugin: its settings and the live state pushed to the pet window. */

export const AUTONOMY = ["ask", "trusted", "full"] as const;
export type Autonomy = (typeof AUTONOMY)[number];

export const AUTONOMY_TEXT: Record<Autonomy, string> = {
	ask: "每次改动都先问我",
	trusted: "日常操作自己办，危险的先问",
	full: "全权托管（仍有硬性禁区）",
};

export interface PetSettings {
	/** What she calls herself. Chinese: 八宝. */
	petName: string;
	userName: string;
	/** Speech bubbles for what she notices. */
	bubbles: boolean;
	/** Yawn and suggest sleep when the user works through the night. */
	nightReminder: boolean;
	/** Put what she knows about the user into the agent's context. */
	inject: boolean;
	/** What a request typed into her ask box may do. */
	askAccess: "readonly" | "edits";
	/** 管家模式: she looks after the device. */
	jarvis: boolean;
	jarvisAutonomy: Autonomy;
	/** Background check of disk, memory, CPU and battery. */
	patrol: boolean;
	patrolMinutes: number;
	/** Also raise a desktop notification for an alert. */
	jarvisNotify: boolean;
	/** Native yes/no dialog when a device action needs approval. */
	jarvisDialog: boolean;
	/** 常驻观察: now and then she looks at the screen to learn how the user works (opt-in, off by default). */
	observe: boolean;
	observeMinutes: number;
	/** Model for 常驻观察, as `provider/id`; empty follows the default model. A cheaper one keeps the cost down. */
	observeModel: string;
	/** 主动建议: when she sees the user struggling (repeated errors, the same question again and again, stuck on one screen) she offers one concrete idea. */
	proactive: boolean;
	/** At least this many minutes between two unprompted suggestions. */
	proactiveMinutes: number;
	/** Read her lines aloud: the webview's own voices, Edge's online voices, a gateway's speech API, or the local offline model (voice plugin). */
	ttsMode: "off" | "system" | "api" | "edge" | "local";
	/** Name of the webview voice; empty picks a natural one in the language of the line. */
	ttsVoice: string;
	/** 语音唤醒: listen for her name through the microphone (opt-in). */
	wake: boolean;
	/** What wakes her; empty uses her name. */
	wakeWord: string;
}

export const DEFAULT_SETTINGS: PetSettings = {
	petName: "八宝",
	userName: "",
	bubbles: true,
	nightReminder: true,
	inject: true,
	askAccess: "readonly",
	jarvis: true,
	jarvisAutonomy: "ask",
	patrol: true,
	patrolMinutes: 10,
	jarvisNotify: true,
	jarvisDialog: true,
	observe: false,
	observeMinutes: 15,
	observeModel: "",
	proactive: true,
	proactiveMinutes: 15,
	ttsMode: "off",
	ttsVoice: "",
	wake: false,
	wakeWord: "",
};

export type Mood = "idle" | "done" | "error" | "thinking" | "waiting" | "listening";

export interface Bubble {
	id: string;
	text: string;
	mood: Mood | "";
	at: number;
}

export interface TaskItem {
	content: string;
	status: "pending" | "in_progress" | "completed";
}

export interface ApprovalView {
	id: string;
	tool: string;
	level: "act" | "danger";
	summary: string;
	detail: string;
	at: number;
	expires: number;
}

export interface AlertView {
	id: string;
	at: number;
	key: string;
	text: string;
	/** One-tap answers shown as buttons under the alert; `prompt` is what she is asked to do when tapped. */
	choices?: { label: string; prompt: string }[];
}

export interface AuditEntry {
	at: number;
	tool: string;
	level: string;
	summary: string;
	verdict: string;
	detail?: string;
}

export interface JobView {
	id: string;
	prompt: string;
	status: "running" | "done" | "error" | "aborted";
	text: string;
	at: number;
	sessionId?: string;
	/** Short answers she offered at the end of her reply, shown as buttons; tapping one sends it as the user's reply. */
	choices?: string[];
}

/** Everything the pet window needs, pushed on every change. */
export interface PetLive {
	name: string;
	/** What she is doing: idle | listening | thinking | working | done | error | waiting. */
	state: string;
	tool: string;
	bubble: Bubble | null;
	tasks: TaskItem[];
	focus: { until: number; total: number } | null;
	approvals: ApprovalView[];
	alerts: AlertView[];
	jobs: JobView[];
	/** A one-shot animation request (wave, cheer, bow ...). */
	action: { id: string; name: string; at: number } | null;
	device: { cpu: number; memPct: number; at: number } | null;
	jarvis: boolean;
	/** What the pet window needs to talk and listen. */
	voice: { tts: PetSettings["ttsMode"]; ttsVoice: string; wake: boolean; wakeWord: string };
	now: number;
}
