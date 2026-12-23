/** What PI's package manager does about a configured package that is not installed. */
type MissingAction = "install" | "skip" | "error";
type Resolve = (onMissing?: (source: string) => Promise<MissingAction>) => Promise<unknown>;

/** How long a chat waits for PI to install missing packages before it starts without them. */
export const PACKAGE_INSTALL_WAIT_MS = 10_000;
/** After an install that was too slow has ended, how long chats use only what is on disk before one tries again. */
export const PACKAGE_RETRY_MS = 10 * 60_000;

/**
 * PI installs every configured but missing package (npm or git, one after another) while it builds a chat's loader, and
 * gives that no time limit: with an unreachable registry the new chat never came. The install gets a short wait; after
 * that the chat starts without those packages while the install goes on. Until it ended, and for a while after, chats in
 * any folder load only what is on disk: they neither wait nor start a second install into the same place.
 */
export class PackageInstallLimit {
	private installing = false;
	private quietUntil = 0;
	private readonly waitMs: number;
	private readonly retryMs: number;

	constructor(waitMs: number = PACKAGE_INSTALL_WAIT_MS, retryMs: number = PACKAGE_RETRY_MS) {
		this.waitMs = waitMs;
		this.retryMs = retryMs;
	}

	async run(resolve: Resolve): Promise<unknown> {
		const installedOnly = () => resolve(async () => "skip");
		if (this.installing || Date.now() < this.quietUntil) return installedOnly();
		const full = resolve();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const slow = Symbol("slow");
		const deadline = new Promise<typeof slow>((done) => {
			timer = setTimeout(() => done(slow), this.waitMs);
		});
		try {
			const result = await Promise.race([full, deadline]);
			if (result !== slow) return result;
		} finally {
			clearTimeout(timer);
		}
		console.warn(`[prometheus] PI 设置里有扩展包没装到磁盘，${this.waitMs / 1000} 秒内没有补装好（网络不通或源太慢）。会话先不带它们启动，安装在后台继续；不需要的包可以在「PI 插件市场 > 已安装」里卸载`);
		this.installing = true;
		const ended = (): void => {
			this.installing = false;
			this.quietUntil = Date.now() + this.retryMs;
		};
		full.then(ended, ended);
		return installedOnly();
	}
}
