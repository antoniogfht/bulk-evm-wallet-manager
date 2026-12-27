/** What the public web version may talk to. Used by the worker and, at build time, for the Content-Security-Policy. */

import { buildNetworks, MAIN_CHAINS } from '../server/core/networks.ts';
import type { ChainId } from '../shared/types.ts';

/** The web version offers the networks with real assets. Test networks are in the desktop app. */
export const WEB_CHAINS: readonly ChainId[] = MAIN_CHAINS;

/** Every subdomain of these two serves the RPC of one network. One entry each keeps the header short. */
const RPC_FAMILIES = ['publicnode.com', 'drpc.org'];

/** Servers with prices. */
const DATA_SERVERS = ['https://coins.llama.fi', 'https://api.dexscreener.com'];

export function allowedServers(chains: readonly ChainId[], localRpcUrl: string | null): string[] {
  const networks = buildNetworks(localRpcUrl);
  const urls = chains.flatMap((id) => networks.get(id)?.defaultRpcs ?? []);
  const origins = [...urls, ...DATA_SERVERS].map((u) => {
    const { origin, hostname } = new URL(u);
    const family = RPC_FAMILIES.find((f) => hostname.endsWith(`.${f}`));
    return family ? `https://*.${family}` : origin;
  });
  return [...new Set(origins)];
}

/** Whether a policy with these servers allows a request to the address. */
export function isAllowed(servers: readonly string[], url: string): boolean {
  const { origin, hostname } = new URL(url);
  return servers.some((s) => (s.startsWith('https://*.') ? origin.startsWith('https://') && hostname.endsWith(s.slice(9)) : s === origin));
}

/** For the worker that also serves networks added by the user. Unencrypted addresses stay blocked. */
export const ANY_SERVER = ['https:'];

/**
 * Content-Security-Policy of the page and of the workers. The page itself needs no other server at all, only the worker
 * does. Even if foreign code got into the worker, it could send data only to the servers in this list.
 * 'wasm-unsafe-eval' allows WebAssembly (SQLite), not eval() of JavaScript.
 */
export function contentPolicy(servers: readonly string[]): string {
  return [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    `connect-src ${["'self'", ...servers].join(' ')}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}
