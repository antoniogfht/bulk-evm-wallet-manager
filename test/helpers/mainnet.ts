/** The app on Mainnet's own code path, but with a chain on this computer behind it. */

import { randomBytes } from 'node:crypto';
import { decodeFunctionData, getAddress, parseAbi } from 'viem';
import type { Hex } from 'viem';
import { afterAll, afterEach, beforeAll, expect } from 'vitest';
import type { FetchLike } from '../../server/core/prices.ts';
import { DEFAULT_SETTINGS } from '../../server/core/settings.ts';
import { Services } from '../../server/services.ts';
import type { Address, PortfolioToken, WalletRow } from '../../shared/types.ts';
import { testConfig, until, walletRows } from './rig.ts';
import type { TestWallet } from './rig.ts';
import { FaultyRpc, TestChain } from './testchain.ts';
import type { Interceptor } from './testchain.ts';

const multicall = parseAbi([
  'struct Call3 { address target; bool allowFailure; bytes callData; }',
  'function aggregate3(Call3[] calls) payable',
]);

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
export const noPrices: FetchLike = async (url) => json(url.includes('llama') ? { coins: {} } : []);

export let chain: TestChain;
/** Everything to close after the test, newest last. */
export const open: { stop: () => unknown }[] = [];

/** Call it once per test file. */
export function useMainnetChain(): void {
  beforeAll(async () => {
    // Chain ID 56 on the local machine: runs the Mainnet code path without touching the real network.
    chain = await TestChain.start({ chainId: 56 });
  });
  afterAll(() => chain.stop());
  afterEach(async () => {
    for (const s of open.splice(0).reverse()) await s.stop();
  });
}

export function mainnet(rpcs: string[] = [chain.url], fetchFn: FetchLike = noPrices): Services {
  const s = new Services(testConfig('', { localRpcUrl: null, envRpcUrls: { 56: rpcs } }), { dbPath: ':memory:', fetchFn, pollMs: 40 });
  open.push({ stop: () => s.close() });
  s.updateSettings({ ...DEFAULT_SETTINGS, rpc: { requestsPerSecond: 200, timeoutMs: 3000, useDefaultRpcs: false } });
  return s;
}

export async function proxied(intercept: Interceptor = () => 'pass'): Promise<FaultyRpc> {
  const proxy = await FaultyRpc.start(chain.url);
  proxy.intercept = intercept;
  open.push({ stop: () => proxy.stop() });
  return proxy;
}

export async function load(s: Services, wallets: TestWallet[]): Promise<void> {
  const r = await s.importWallets(wallets.map((w) => w.hex).join('\n'), false);
  expect(r).toMatchObject({ added: wallets.length, errorCount: 0 });
}

/** Adds wallets without a key, to have many of them quickly. */
export function watch(s: Services, count: number): Address[] {
  const addresses = Array.from({ length: count }, () => getAddress(`0x${randomBytes(20).toString('hex')}`));
  s.portfolio.addWallets(addresses.map((address) => ({ address, label: '' })));
  return addresses;
}

export const rows = (s: Services): WalletRow[] => walletRows(s, 56);
export const tokenIn = (s: Services, address: Address): PortfolioToken | undefined =>
  s.portfolio.portfolio(56).tokens.find((t) => t.address === address);
export const scanned = (s: Services): Promise<void> => until(() => !s.portfolio.scanState.running, 'the end of the scan');

/** The reads inside a request to Multicall3. */
export function readsIn({ method, params }: Parameters<Interceptor>[0]): { target: string; wallet: string }[] {
  const { data } = (params[0] ?? {}) as { data?: Hex };
  if (method !== 'eth_call' || !data?.startsWith('0x82ad56cb')) return [];
  const [calls] = decodeFunctionData({ abi: multicall, data }).args;
  return calls.map(({ target, callData }) => ({ target: target.toLowerCase(), wallet: `0x${callData.slice(-40).toLowerCase()}` }));
}

/** The app refuses this contract, but any contract can start to behave like this after it was added. */
export async function addGasBomb(s: Services): Promise<void> {
  const bomb = await chain.deploy('GasBombToken');
  s.db
    .prepare("INSERT INTO tokens (chain_id, address, name, symbol, decimals, version, created_at) VALUES (56, ?, 'Bomb', 'BOMB', 18, 1, 0)")
    .run(bomb);
}
