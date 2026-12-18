// Subscription sign-ins: AI vendors whose plan (Claude Pro/Max, ChatGPT, Copilot, SuperGrok, Kimi Code...)
// is signed in to with the vendor's own OAuth page instead of an API key. The credentials go into the
// PI agent's auth.json, so the vendor's models show up in every model picker once signed in.

/** One vendor Bambao can sign in to with OAuth. */
export interface SubscriptionInfo {
	/** PI provider id, e.g. `anthropic`, `openai-codex`, `github-copilot`. */
	id: string;
	/** Display name, e.g. "Anthropic (Claude Pro/Max)". */
	name: string;
	/** The vendor's own words for the button, e.g. "Sign in with ChatGPT". */
	loginLabel?: string;
	/** Backed by a paid plan rather than pay-as-you-go credits. */
	subscription: boolean;
	/** Signed in with OAuth right now. */
	signedIn: boolean;
	/** The provider has another kind of credential (an API key or environment variable) instead. */
	otherAuth: boolean;
	/** Models this provider offers. */
	models: number;
}

/** Something the sign-in needs the user to type or pick. */
export type SubscriptionPrompt =
	| { kind: "text" | "secret" | "code"; message: string; placeholder?: string }
	| { kind: "select"; message: string; options: { id: string; label: string; description?: string }[] };

export type SubscriptionLoginStatus = "waiting" | "done" | "failed" | "canceled";

/** Where one sign-in stands; the UI polls it until it is no longer `waiting`. */
export interface SubscriptionLoginState {
	id: string;
	provider: string;
	status: SubscriptionLoginStatus;
	/** The vendor's sign-in page, to open in a browser. */
	url?: string;
	instructions?: string;
	/** A device code to type on `verificationUri` (GitHub Copilot, Kimi, xAI...). */
	deviceCode?: { userCode: string; verificationUri: string; expiresAt?: number };
	/** Latest progress or info line from the vendor's flow. */
	message?: string;
	links?: { url: string; label?: string }[];
	/** An open question; answer it with `subscription.answer`. */
	prompt?: SubscriptionPrompt & { id: string };
	error?: string;
}

/** One model of a subscription vendor, with whether the user hid it from the pickers. */
export interface SubscriptionModel {
	id: string;
	name: string;
	hidden: boolean;
}

/** One sign-in to a subscription vendor. A vendor can have several; one of them is current. */
export interface SubscriptionAccount {
	id: string;
	/** The user's name for it, the account email by default. */
	name: string;
	email?: string;
	/** The plan the token reports (Max, Pro, Plus...), when it does. */
	plan?: string;
	/** This is the account in PI's auth.json, whose models and quota are in use. */
	current: boolean;
}

/** What changed about a vendor's accounts: the list and, when known, why Bambao moved off one. */
export interface SubscriptionAccountsResult {
	provider: string;
	accounts: SubscriptionAccount[];
	/** The account switched away from and the reason, when this call did a switch. */
	switched?: { from: string; to: string; reason: "quota" | "manual" };
}

/** One rolling allowance window of a plan (5 hours, a week, one model...). */
export interface SubscriptionQuotaWindow {
	id: string;
	label: string;
	/** Share of the window used, 0 to 100. */
	usedPercent: number;
	/** When the window resets, ISO time. */
	resetsAt?: string;
}

/** Live allowance of a signed-in subscription. */
export interface SubscriptionQuota {
	provider: string;
	/** False when Bambao knows no allowance endpoint for this vendor. */
	supported: boolean;
	plan?: string;
	windows: SubscriptionQuotaWindow[];
	fetchedAt: string;
	error?: string;
}
