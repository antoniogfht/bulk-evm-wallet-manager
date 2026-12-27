/** A batch-ready app that reaches the test chain through an RPC which can be told to fail. */

import { rmSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import type { Address } from '../../shared/types.ts';
import { newWallet, Rig } from './rig.ts';
import type { TestWallet } from './rig.ts';
import { FaultyRpc, TestChain } from './testchain.ts';

export const USDT = 10n ** 18n;
export let chain: TestChain;
export let proxy: FaultyRpc;
export let rig: Rig;
export let usdt: Address;
export let dest: TestWallet;
/** Source wallet with 100 USDT and no coins for gas. */
export let w: TestWallet;
/** Folders to delete at the end. */
export const crashDirs: string[] = [];

/** Prepares everything above for each test. Call it once per test file. */
export function useFaultyChain(): void {
  beforeAll(async () => {
    chain = await TestChain.start();
    usdt = await chain.deploy('TestToken', ['Tether USD', 'USDT', 18]);
  });
  afterAll(async () => {
    await chain.stop();
    for (const d of crashDirs) rmSync(d, { recursive: true, force: true });
  });
  beforeEach(async () => {
    proxy = await FaultyRpc.start(chain.url);
    rig = new Rig(chain, proxy.url);
    dest = newWallet();
    w = newWallet();
    await rig.setupMaster();
    await rig.importWallets([w]);
    await chain.mint(usdt, w.address, 100n * USDT);
  });
  afterEach(async () => {
    proxy.intercept = () => 'pass';
    await rig.dispose();
    await proxy.stop();
  });
}
