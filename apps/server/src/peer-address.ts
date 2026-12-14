// Which address of this machine the other machine should call to reach a lent folder. On the same network the LAN
// address is enough and nothing needs to go through the internet; the public tunnel is only for machines that are
// elsewhere. Pure, so it can be tested without a network.
export interface ReachInfo {
	/** Public tunnel address, when one is on. */
	tunnelUrl?: string;
	/** HTTPS domains the owner set up for this machine. */
	domains: readonly string[];
	/** This machine's LAN addresses; empty unless LAN access is on and listening. */
	lanAddresses: readonly string[];
	lanPort: number;
	/** Port of the always-on local listener (reachable from the same machine only). */
	localPort: number;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function octets(host: string): number[] | undefined {
	const m = IPV4.exec(host);
	if (!m) return undefined;
	const n = m.slice(1).map(Number);
	return n.every((x) => x >= 0 && x <= 255) ? n : undefined;
}

export function isLoopbackHost(host: string): boolean {
	return host === "localhost" || host === "::1" || host === "[::1]" || octets(host)?.[0] === 127;
}

/** Loopback, link-local, RFC 1918 ranges and `.local` names: places only this network can reach. */
export function isPrivateHost(host: string): boolean {
	if (isLoopbackHost(host) || host.endsWith(".local")) return true;
	const o = octets(host);
	if (!o) return false;
	const [a, b] = o as [number, number, number, number];
	return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/** Of the LAN addresses, the one on the same /24 as the other machine, else the first. */
function nearest(addresses: readonly string[], host: string): string | undefined {
	const want = octets(host);
	if (want) {
		const same = addresses.find((a) => {
			const o = octets(a);
			return o && o[0] === want[0] && o[1] === want[1] && o[2] === want[2];
		});
		if (same) return same;
	}
	return addresses[0];
}

function hostOf(url: string | undefined): string | undefined {
	if (!url) return undefined;
	try {
		return new URL(url).hostname;
	} catch {
		return undefined;
	}
}

const trim = (u: string): string => u.replace(/\/+$/, "");

/** Base address (no path) the other machine should use, or undefined when none of ours can be reached from there. */
export function pickPeerBase(info: ReachInfo, remoteUrl?: string): string | undefined {
	const host = hostOf(remoteUrl);
	const tunnel = info.tunnelUrl ? trim(info.tunnelUrl) : undefined;
	const domain = info.domains.find((d) => !d.startsWith("*."));
	const lan = (): string | undefined => {
		const a = nearest(info.lanAddresses, host ?? "");
		return a ? `http://${a}:${info.lanPort}` : undefined;
	};
	if (host && isLoopbackHost(host)) return `http://127.0.0.1:${info.localPort}`;
	if (host && isPrivateHost(host)) return lan() ?? tunnel;
	if (host) return tunnel ?? (domain ? `https://${domain}` : undefined);
	return tunnel ?? lan();
}
