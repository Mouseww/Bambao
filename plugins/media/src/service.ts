import { randomUUID } from "node:crypto";
import { access, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createJsonStore, type JsonStore } from "@bambao/plugin-sdk";
import { adapterFor, resolveProvider } from "./adapters/index.ts";
import { extOf, mask } from "./http.ts";
import { DEFAULT_SETTINGS, PROTOCOLS, type MediaAsset, type MediaImage, type MediaKind, type MediaModel, type MediaProvider, type MediaSettings, type Resolved } from "./types.ts";

export interface Cost {
	amount: number;
	currency: string;
}

export interface MediaJob {
	id: string;
	providerId: string;
	modelId: string;
	kind: MediaKind;
	prompt: string;
	status: "running" | "done" | "failed" | "cancelled";
	taskId: string;
	files: SavedFile[];
	error?: string;
	estimate?: Cost;
	saveDir: string;
	createdAt: number;
	updatedAt: number;
}

export interface SavedFile {
	path: string;
	mimeType: string;
	sizeBytes: number;
}

export interface GenerateInput {
	kind: MediaKind;
	/** "providerId/modelId" or just a model id; empty means the default for the kind. */
	model?: string;
	prompt: string;
	size?: string;
	aspectRatio?: string;
	count?: number;
	duration?: number;
	images?: MediaImage[];
}

export interface RunOptions {
	saveDir: string;
	signal?: AbortSignal;
	/** The user already agreed to the cost (a confirmation dialog the caller showed). */
	confirmed?: boolean;
	/** Nobody can answer a question: videos are refused. */
	unattended?: boolean;
}

/** Thrown when a video needs the user's yes first; carries what to show them. */
export class NeedsConfirmation extends Error {
	info: { model: string; seconds?: number; estimate?: Cost; spentToday: number; dailyLimit: number };
	constructor(info: NeedsConfirmation["info"]) {
		super("需要确认费用后才能生成视频");
		this.info = info;
	}
}

export interface MediaServiceOptions {
	dir: string;
	fetchImpl?: typeof fetch;
	/** Gap between status checks while waiting. */
	pollMs?: number;
	now?: () => number;
	onJob?: (job: MediaJob) => void;
}

interface Usage {
	days: Record<string, { count: number; spent: number }>;
}

const IMAGE_WAIT_MS = 120_000;
const JOB_TIMEOUT_MS = 30 * 60_000;

const slug = (s: string) =>
	s
		.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
		.replace(/\s+/g, "-")
		.slice(0, 30)
		.replace(/^-+|-+$/g, "") || "media";

export class MediaService {
	private providersFile: JsonStore<{ providers: MediaProvider[] }>;
	private settingsFile: JsonStore<MediaSettings>;
	private usageFile: JsonStore<Usage>;
	private jobsFile: JsonStore<{ jobs: MediaJob[] }>;
	private fetchImpl: typeof fetch;
	private pollMs: number;
	private now: () => number;
	private onJob?: (job: MediaJob) => void;
	private timer?: ReturnType<typeof setInterval>;
	private polling = new Set<string>();

	constructor(opts: MediaServiceOptions) {
		this.providersFile = createJsonStore(join(opts.dir, "providers.json"), () => ({ providers: [] }));
		this.settingsFile = createJsonStore(join(opts.dir, "settings.json"), () => ({ ...DEFAULT_SETTINGS }));
		this.usageFile = createJsonStore(join(opts.dir, "usage.json"), () => ({ days: {} }));
		this.jobsFile = createJsonStore(join(opts.dir, "jobs.json"), () => ({ jobs: [] }));
		this.fetchImpl = opts.fetchImpl ?? fetch;
		this.pollMs = opts.pollMs ?? 2000;
		this.now = opts.now ?? Date.now;
		this.onJob = opts.onJob;
	}

	// ---------- config ----------

	/** Providers for a client: keys masked. */
	async listProviders(): Promise<MediaProvider[]> {
		return (await this.providersFile.read()).providers.map((p) => ({ ...p, apiKey: mask(p.apiKey) }));
	}

	async saveProvider(input: MediaProvider): Promise<MediaProvider> {
		validateProvider(input);
		let saved!: MediaProvider;
		await this.providersFile.update((cur) => {
			const old = cur.providers.find((p) => p.id === input.id);
			if (old?.readOnly) throw new Error("这个提供方由 Bambao 管理，不能修改");
			const keepKey = !input.apiKey || (old && input.apiKey === mask(old.apiKey));
			saved = { ...input, apiKey: keepKey ? old?.apiKey : input.apiKey, enabled: input.enabled ?? true };
			return { providers: old ? cur.providers.map((p) => (p.id === input.id ? saved : p)) : [...cur.providers, saved] };
		});
		return { ...saved, apiKey: mask(saved.apiKey) };
	}

	async deleteProvider(id: string): Promise<void> {
		await this.providersFile.update((cur) => {
			if (cur.providers.find((p) => p.id === id)?.readOnly) throw new Error("这个提供方由 Bambao 管理，不能删除");
			return { providers: cur.providers.filter((p) => p.id !== id) };
		});
	}

	async getSettings(): Promise<MediaSettings> {
		return { ...DEFAULT_SETTINGS, ...(await this.settingsFile.read()) };
	}

	async saveSettings(patch: Partial<MediaSettings>): Promise<MediaSettings> {
		const next = await this.settingsFile.update((cur) => {
			const merged = { ...DEFAULT_SETTINGS, ...cur };
			if ("defaultImage" in patch) merged.defaultImage = patch.defaultImage || undefined;
			if ("defaultVideo" in patch) merged.defaultVideo = patch.defaultVideo || undefined;
			if (typeof patch.dailyLimit === "number" && patch.dailyLimit >= 0) merged.dailyLimit = patch.dailyLimit;
			if (typeof patch.dailyCountLimit === "number" && patch.dailyCountLimit >= 0) merged.dailyCountLimit = Math.floor(patch.dailyCountLimit);
			if (typeof patch.confirmVideo === "boolean") merged.confirmVideo = patch.confirmVideo;
			if (Array.isArray(patch.noAsk)) merged.noAsk = [...new Set(patch.noAsk.filter((x): x is string => typeof x === "string"))];
			return merged;
		});
		return { ...DEFAULT_SETTINGS, ...next };
	}

	/** Checks the connection with a request that costs nothing: any answer but a refused key counts as reachable. */
	async testProvider(id: string): Promise<{ ok: boolean; message: string }> {
		const p = (await this.providersFile.read()).providers.find((x) => x.id === id);
		if (!p) throw new Error("提供方不存在");
		const r = resolveProvider(p, this.fetchImpl);
		const url = p.protocol === "gemini" ? `${r.baseUrl}/models` : p.protocol === "fal" ? r.baseUrl : `${r.baseUrl}/models`;
		try {
			const res = await this.fetchImpl(url, { headers: r.headers, signal: AbortSignal.timeout(10_000) });
			if (res.status === 401 || res.status === 403) return { ok: false, message: `密钥被拒绝（HTTP ${res.status}）` };
			return { ok: true, message: `可以连接（HTTP ${res.status}）` };
		} catch (err) {
			return { ok: false, message: `连不上：${err instanceof Error ? err.message : String(err)}` };
		}
	}

	// ---------- model choice and limits ----------

	async pick(kind: MediaKind, ref?: string): Promise<{ provider: MediaProvider; model: MediaModel; ref: string }> {
		const providers = (await this.providersFile.read()).providers.filter((p) => p.enabled !== false);
		const settings = await this.getSettings();
		const want = ref?.trim() || (kind === "image" ? settings.defaultImage : settings.defaultVideo);
		const label = kind === "image" ? "图片" : "视频";
		if (!providers.some((p) => p.models.some((m) => m.kind === kind))) throw new Error(`还没有配置${label}提供方。请到「设置 › AI 网关 › 图片与视频」添加。`);
		for (const p of providers) {
			for (const m of p.models) {
				if (m.kind !== kind) continue;
				const full = `${p.id}/${m.id}`;
				if (want ? full === want || m.id === want : true) return { provider: p, model: m, ref: full };
			}
		}
		throw new Error(`找不到${label}模型：${want}`);
	}

	estimate(model: MediaModel, input: GenerateInput): Cost | undefined {
		const price = model.price;
		if (!price) return undefined;
		const units = price.unit === "image" ? (input.kind === "image" ? Math.max(1, input.count ?? 1) : 1) : (input.duration ?? 5);
		return { amount: Math.round(price.amount * units * 10000) / 10000, currency: price.currency };
	}

	private day(): string {
		return new Date(this.now()).toLocaleDateString("sv");
	}

	async usageToday(): Promise<{ count: number; spent: number }> {
		return (await this.usageFile.read()).days[this.day()] ?? { count: 0, spent: 0 };
	}

	private async checkLimits(est: Cost | undefined): Promise<void> {
		const s = await this.getSettings();
		const u = await this.usageToday();
		if (s.dailyCountLimit > 0 && u.count + 1 > s.dailyCountLimit) throw new Error(`已达到今日调用次数上限（${s.dailyCountLimit} 次）。可在设置里调整。`);
		if (s.dailyLimit > 0 && est && u.spent + est.amount > s.dailyLimit) throw new Error(`会超过今日费用上限：已用 ${u.spent}，这次约 ${est.amount} ${est.currency}，上限 ${s.dailyLimit}。可在设置里调整。`);
	}

	private async record(est: Cost | undefined): Promise<void> {
		const day = this.day();
		await this.usageFile.update((cur) => {
			const keep = Object.keys(cur.days).sort().slice(-30);
			const days: Usage["days"] = {};
			for (const k of keep) days[k] = cur.days[k]!;
			const d = days[day] ?? { count: 0, spent: 0 };
			days[day] = { count: d.count + 1, spent: Math.round((d.spent + (est?.amount ?? 0)) * 10000) / 10000 };
			return { days };
		});
	}

	// ---------- generating ----------

	async generateImage(input: GenerateInput, opts: RunOptions): Promise<{ files: SavedFile[]; model: string }> {
		const { provider, model, ref } = await this.pick("image", input.model);
		if (input.images?.length && !model.caps.edit && provider.protocol !== "openai-images" && provider.protocol !== "gemini") throw new Error(`模型 ${model.id} 不支持带参考图的编辑`);
		const est = this.estimate(model, { ...input, kind: "image" });
		await this.checkLimits(est);
		const r = resolveProvider(provider, this.fetchImpl);
		const adapter = adapterFor(provider.protocol);
		const req = { kind: "image" as const, model: model.id, prompt: input.prompt, size: input.size, aspectRatio: input.aspectRatio, count: input.count, images: input.images };
		const sub = await adapter.submit(req, r, opts.signal);
		let assets: MediaAsset[];
		if ("done" in sub) assets = sub.done;
		else {
			if (!adapter.poll) throw new Error("这个协议不支持轮询");
			const stop = this.now() + IMAGE_WAIT_MS;
			for (;;) {
				opts.signal?.throwIfAborted();
				const st = await adapter.poll(sub.taskId, r, opts.signal);
				if (st.status === "done") {
					assets = st.assets;
					break;
				}
				if (st.status === "failed") throw new Error(st.reason);
				if (this.now() > stop) throw new Error("等待图片超时（2 分钟）");
				await sleep(this.pollMs, opts.signal);
			}
		}
		await this.record(est);
		return { files: await this.save(assets, opts.saveDir, input.prompt, r, opts.signal), model: ref };
	}

	/** What a call would cost and whether the user must be asked first; nothing is sent or charged. */
	async quote(kind: MediaKind, ref: string | undefined, o: { duration?: number; count?: number }): Promise<{ model: string; estimate?: Cost; spentToday: number; dailyLimit: number; needsConfirm: boolean }> {
		const { model, ref: full } = await this.pick(kind, ref);
		const settings = await this.getSettings();
		const u = await this.usageToday();
		const estimate = this.estimate(model, { kind, prompt: "", duration: o.duration, count: o.count });
		return { model: full, estimate, spentToday: u.spent, dailyLimit: settings.dailyLimit, needsConfirm: kind === "video" && settings.confirmVideo && !settings.noAsk.includes(full) };
	}

	/** Starts a video job. Returns at once; follow it with `waitJob` or the background poller. */
	async submitVideo(input: GenerateInput, opts: RunOptions): Promise<MediaJob> {
		if (opts.unattended) throw new Error("无人值守的运行不允许生成视频");
		const { provider, model, ref } = await this.pick("video", input.model);
		const est = this.estimate(model, { ...input, kind: "video" });
		const settings = await this.getSettings();
		if (settings.confirmVideo && !settings.noAsk.includes(ref) && !opts.confirmed) {
			const u = await this.usageToday();
			throw new NeedsConfirmation({ model: ref, seconds: input.duration, estimate: est, spentToday: u.spent, dailyLimit: settings.dailyLimit });
		}
		await this.checkLimits(est);
		const r = resolveProvider(provider, this.fetchImpl);
		const adapter = adapterFor(provider.protocol);
		const req = { kind: "video" as const, model: model.id, prompt: input.prompt, aspectRatio: input.aspectRatio, size: input.size, duration: input.duration, images: input.images };
		const sub = await adapter.submit(req, r, opts.signal);
		await this.record(est);
		const now = this.now();
		const base: MediaJob = { id: randomUUID(), providerId: provider.id, modelId: model.id, kind: "video", prompt: input.prompt, status: "running", taskId: "", files: [], estimate: est, saveDir: opts.saveDir, createdAt: now, updatedAt: now };
		let job: MediaJob;
		if ("done" in sub) {
			job = { ...base, status: "done", files: await this.save(sub.done, opts.saveDir, input.prompt, r, opts.signal) };
		} else {
			job = { ...base, taskId: sub.taskId };
		}
		await this.jobsFile.update((cur) => ({ jobs: [job, ...cur.jobs].slice(0, 200) }));
		this.onJob?.(job);
		return job;
	}

	async getJob(id: string): Promise<MediaJob | undefined> {
		return (await this.jobsFile.read()).jobs.find((j) => j.id === id);
	}

	async listJobs(): Promise<MediaJob[]> {
		return (await this.jobsFile.read()).jobs;
	}

	private async patchJob(id: string, patch: Partial<MediaJob>): Promise<MediaJob | undefined> {
		let out: MediaJob | undefined;
		await this.jobsFile.update((cur) => ({
			jobs: cur.jobs.map((j) => {
				if (j.id !== id) return j;
				out = { ...j, ...patch, updatedAt: this.now() };
				return out;
			}),
		}));
		if (out) this.onJob?.(out);
		return out;
	}

	/** One status check of a running job; saves the files when it is done. */
	async pollJob(id: string, signal?: AbortSignal): Promise<MediaJob | undefined> {
		const job = await this.getJob(id);
		if (!job || job.status !== "running" || this.polling.has(id)) return job;
		this.polling.add(id);
		try {
			if (this.now() - job.createdAt > JOB_TIMEOUT_MS) return await this.patchJob(id, { status: "failed", error: "超过 30 分钟仍未完成" });
			const provider = (await this.providersFile.read()).providers.find((p) => p.id === job.providerId);
			if (!provider) return await this.patchJob(id, { status: "failed", error: "提供方已被删除" });
			const adapter = adapterFor(provider.protocol);
			const r = resolveProvider(provider, this.fetchImpl);
			try {
				const st = await adapter.poll!(job.taskId, r, signal);
				if (st.status === "failed") return await this.patchJob(id, { status: "failed", error: st.reason });
				if (st.status === "done") return await this.patchJob(id, { status: "done", files: await this.save(st.assets, job.saveDir, job.prompt, r, signal) });
				return job;
			} catch (err) {
				// A network blip must not fail a paid job; the 30 minute limit still ends it.
				if (signal?.aborted) throw err;
				return job;
			}
		} finally {
			this.polling.delete(id);
		}
	}

	async waitJob(id: string, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<MediaJob | undefined> {
		const stop = this.now() + opts.timeoutMs;
		for (;;) {
			const job = await this.pollJob(id, opts.signal);
			if (!job || job.status !== "running" || this.now() >= stop) return job;
			await sleep(this.pollMs, opts.signal);
		}
	}

	async cancelJob(id: string): Promise<MediaJob | undefined> {
		const job = await this.getJob(id);
		if (!job || job.status !== "running") return job;
		const provider = (await this.providersFile.read()).providers.find((p) => p.id === job.providerId);
		if (provider) {
			const adapter = adapterFor(provider.protocol);
			await adapter.cancel?.(job.taskId, resolveProvider(provider, this.fetchImpl)).catch(() => undefined);
		}
		return this.patchJob(id, { status: "cancelled" });
	}

	/** Keeps unfinished jobs moving (also after a restart) and saves their files when they finish. */
	startPolling(everyMs = 10_000): void {
		this.stopPolling();
		const tick = async () => {
			for (const j of (await this.listJobs()).filter((x) => x.status === "running")) await this.pollJob(j.id).catch(() => undefined);
		};
		this.timer = setInterval(() => void tick(), everyMs);
		void tick();
	}

	stopPolling(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
	}

	// ---------- saving ----------

	private async save(assets: MediaAsset[], dir: string, prompt: string, r: Resolved, signal?: AbortSignal): Promise<SavedFile[]> {
		await mkdir(dir, { recursive: true });
		const stamp = new Date(this.now()).toLocaleString("sv").replace(/[: ]/g, "").replace(/-/g, "").replace(/^(\d{8})(\d{6})$/, "$1-$2");
		const files: SavedFile[] = [];
		for (const [i, a] of assets.entries()) {
			let data = a.data;
			let mimeType = a.mimeType;
			if (!data && a.url) {
				// A temporary vendor link is downloaded now; it may not be valid later.
				const res = await r.fetchImpl(a.url, { headers: a.headers, signal });
				if (!res.ok) throw new Error(`下载结果失败（HTTP ${res.status}）`);
				data = Buffer.from(await res.arrayBuffer());
				const ct = res.headers.get("content-type");
				if (ct && !ct.startsWith("text/") && !ct.includes("json")) mimeType = ct.split(";")[0]!.trim();
			}
			if (!data) throw new Error("结果里没有可保存的内容");
			let path = join(dir, `${stamp}-${slug(prompt)}${assets.length > 1 ? `-${i + 1}` : ""}.${extOf(mimeType)}`);
			for (let n = 2; await exists(path); n++) path = join(dir, `${stamp}-${slug(prompt)}-${i + 1}-${n}.${extOf(mimeType)}`);
			await writeFile(path, data);
			files.push({ path, mimeType, sizeBytes: data.length });
		}
		return files;
	}
}

async function exists(p: string): Promise<boolean> {
	try {
		await access(p);
		return true;
	} catch {
		return false;
	}
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason);
		const t = setTimeout(resolve, ms);
		signal?.addEventListener(
			"abort",
			() => {
				clearTimeout(t);
				reject(signal.reason);
			},
			{ once: true },
		);
	});
}

export function validateProvider(p: MediaProvider): void {
	if (!p || typeof p !== "object") throw new Error("提供方格式不对");
	if (!/^[a-z0-9][a-z0-9_-]{0,40}$/i.test(p.id ?? "")) throw new Error("提供方 id 只能用字母、数字、- 和 _");
	if (!p.name?.trim()) throw new Error("提供方需要名字");
	if (!PROTOCOLS.includes(p.protocol)) throw new Error(`不支持的协议：${p.protocol}`);
	if (!/^https?:\/\//i.test(p.baseUrl ?? "")) throw new Error("地址要以 http:// 或 https:// 开头");
	if (!Array.isArray(p.models) || p.models.some((m) => !m.id || (m.kind !== "image" && m.kind !== "video"))) throw new Error("模型列表格式不对");
}
