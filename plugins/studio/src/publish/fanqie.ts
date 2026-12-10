/**
 * Fanqie has no public API. This drives the built-in browser (which keeps its own profile, so a login stays across runs
 * and no password is ever stored) with the page selectors that AI_Writer's publisher also relies on. It fills a chapter
 * and, at most, saves a draft. It never presses publish: the user does.
 */
export const LOGIN_URL = "https://fanqienovel.com/main/writer/login";

/** Calls a method of the browser plugin. */
export type BrowserCall = (method: string, params: Record<string, unknown>) => Promise<unknown>;

const SEL = {
	loginTab: "#slogin-pc-login-form > div.slogin-pc-form-header > div > div.slogin-pc-form-header__title__tab.slogin-pc-form-header__title__tab--dim",
	qr: "#slogin-pc-login-form > div.slogin-pc-login-form__form-container > form > div > div.slogin-qrcode-scan-page__content > div.slogin-qrcode-scan-page__content__code > img",
	number: "span.left-input > input",
	title: 'input[placeholder="请输入标题"]',
	editor: "div.syl-editor > div.ProseMirror",
	guide: "#app > div > div > div > div.publish-header",
};

const WAIT = `const sleep=ms=>new Promise(r=>setTimeout(r,ms));const wait=async(sel,ms)=>{const end=Date.now()+ms;while(Date.now()<end){const el=document.querySelector(sel);if(el)return el;await sleep(300)}return null};`;

export const qrScript = (): string =>
	`(async()=>{${WAIT}const tab=await wait(${JSON.stringify(SEL.loginTab)},15000);if(tab)tab.click();const img=await wait(${JSON.stringify(SEL.qr)},15000);if(!img)return null;for(let i=0;i<20;i++){const s=img.getAttribute('src');if(s)return s;await sleep(500)}return null})()`;

export const fillScript = (c: { number: number; title: string; body: string }): string =>
	`(async(n,title,body)=>{${WAIT}const num=await wait(${JSON.stringify(SEL.number)},30000);if(!num)return{ok:false,reason:location.href.includes('login')?'login':'layout',note:'没有找到章节序号框'};` +
	`const g=document.querySelector(${JSON.stringify(SEL.guide)});if(g)g.click();` +
	`const set=(el,v)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))};` +
	`const t=await wait(${JSON.stringify(SEL.title)},5000);const ed=await wait(${JSON.stringify(SEL.editor)},5000);if(!t||!ed)return{ok:false,reason:'layout',note:'没有找到标题或正文框'};` +
	`set(num,String(n));set(t,title);ed.focus();document.execCommand('selectAll');document.execCommand('insertText',false,body);` +
	`await sleep(600);set(num,String(n));set(t,title);` +
	`return{ok:true,words:ed.innerText.replace(/\\s/g,'').length,number:num.value,title:t.value}})(${JSON.stringify(c.number)},${JSON.stringify(c.title)},${JSON.stringify(c.body)})`;

export const draftScript = (): string => `(async()=>{${WAIT}await sleep(1500);const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('存草稿'));if(!b)return false;b.click();await sleep(1500);return true})()`;

export interface FillResult {
	ok: boolean;
	reason?: "login" | "layout";
	note?: string;
	words?: number;
	number?: string;
	title?: string;
}

const val = async (b: BrowserCall, tab: string, expression: string): Promise<unknown> => ((await b("script", { tab, expression })) as { value: unknown }).value;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Opens the login page on the QR tab; returns the tab and the QR picture's address. */
export async function startLogin(b: BrowserCall): Promise<{ tab: string; qr: string }> {
	const { id } = (await b("tab.new", { url: LOGIN_URL })) as { id: string };
	await sleep(1500);
	const qr = await val(b, id, qrScript());
	if (typeof qr !== "string" || !qr) {
		await b("tab.close", { tab: id }).catch(() => undefined);
		throw new Error("没有拿到二维码，番茄的登录页可能改版了");
	}
	return { tab: id, qr };
}

/** Signed in once the tab has left the login page. The tab is closed then. */
export async function loginStatus(b: BrowserCall, tab: string): Promise<{ loggedIn: boolean }> {
	const r = (await b("script", { tab, expression: "location.href" })) as { value: string };
	const loggedIn = typeof r.value === "string" && !r.value.includes("login");
	if (loggedIn) await b("tab.close", { tab }).catch(() => undefined);
	return { loggedIn };
}

const NEAR = 0.9;

/**
 * Opens the new-chapter page of the book and fills number, title and body. With `draft` it presses save-draft and closes
 * the tab; without, the filled page stays open for the user to look over and publish.
 */
export async function fillChapter(b: BrowserCall, o: { url: string; number: number; title: string; body: string; draft: boolean }): Promise<FillResult & { draftSaved?: boolean }> {
	const { id } = (await b("tab.new", { url: o.url })) as { id: string };
	let keep = false;
	try {
		await sleep(2000);
		const r = (await val(b, id, fillScript(o))) as FillResult;
		if (!r.ok) return r;
		const want = o.body.replace(/\s/g, "").length;
		if ((r.words ?? 0) < want * NEAR) return { ok: false, reason: "layout", note: `正文只填进了 ${r.words ?? 0}/${want} 字` };
		if (o.draft) return { ...r, draftSaved: (await val(b, id, draftScript())) === true };
		keep = true;
		return r;
	} finally {
		if (!keep) await b("tab.close", { tab: id }).catch(() => undefined);
	}
}
