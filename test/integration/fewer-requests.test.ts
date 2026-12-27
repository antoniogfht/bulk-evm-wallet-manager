/** A batch asks the network as little as possible. None of the shortcuts may weaken the checks around a transaction. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChainClient } from '../../server/core/chain.ts';
import { RpcPool } from '../../server/core/rpc.ts';
import { chain, dest, proxy, rig, usdt, USDT, useFaultyChain, w } from '../helpers/faultyChain.ts';
import { newWallets, until } from '../helpers/rig.ts';
import { BNB, FaultyRpc } from '../helpers/testchain.ts';

useFaultyChain();

const RECEIPT = 'eth_getTransactionReceipt';

describe('several RPCs', () => {
  let second: FaultyRpc;
  beforeEach(async () => {
    second = await FaultyRpc.start(chain.url);
    rig.services.setCustomRpcs(31337, [proxy.url, second.url]);
  });
  afterEach(() => second.stop());

  it('share harmless questions, while nonces, balances and broadcasts stay with the first one', async () => {
    const wallets = newWallets(8);
    await rig.importWallets(wallets);
    for (const { address } of wallets) await chain.mint(usdt, address, USDT);
    const plan = await rig.plan(usdt, wallets, dest.address, { concurrency: 8 });
    second.calls.length = 0;
    const job = await rig.execute(plan.id);
    expect(job.status).toBe('completed');
    expect(await chain.tokenBalance(usdt, dest.address)).toBe(8n * USDT);
    expect(second.calls).toContain(RECEIPT);
    for (const method of ['eth_getTransactionCount', 'eth_getBalance', 'eth_sendRawTransaction']) {
      expect(second.calls).not.toContain(method);
    }
  });

  it('a second RPC that is behind and refuses the transfer does not fail the wallet', async () => {
    const plan = await rig.plan(usdt, [w], dest.address);
    let refused = 0;
    second.intercept = (c) => {
      if (c.method === RECEIPT) return { result: null };
      if (!['eth_call', 'eth_estimateGas'].includes(c.method)) return 'pass';
      refused++;
      return { error: { code: 3, message: 'execution reverted: transfer amount exceeds balance' } };
    };
    // The first RPC is busy with something else, so the second one is asked first.
    const { pool } = rig.services.chain(31337);
    let hold = true;
    proxy.intercept = (c) => (hold && c.method === 'web3_clientVersion' ? 'hang' : 'pass');
    const busy = pool.request('web3_clientVersion').catch(() => undefined);
    await until(() => proxy.calls.includes('web3_clientVersion'), 'the first RPC to be busy');
    const job = await rig.execute(plan.id);
    hold = false;
    await busy;
    expect(refused).toBeGreaterThan(0);
    expect(job.status).toBe('completed');
    expect(await chain.tokenBalance(usdt, dest.address)).toBe(100n * USDT);
  });
});

describe('waiting for a result', () => {
  it('without a new block, the receipt is not asked for again and again', async () => {
    await chain.setBalance(w.address, BNB / 100n);
    const plan = await rig.plan(usdt, [w], dest.address);
    await chain.automine(false);
    try {
      rig.services.engine.start(plan.id);
      await until(() => proxy.calls.includes('eth_sendRawTransaction'), 'the broadcast');
      proxy.calls.length = 0;
      await new Promise((r) => setTimeout(r, 1200));
      const asked = proxy.calls.filter((m) => m === RECEIPT).length;
      const polls = proxy.calls.filter((m) => m === 'eth_blockNumber').length;
      // One slow check in six still asks, in case the RPC does not notice new blocks.
      expect(asked).toBeGreaterThan(0);
      expect(asked).toBeLessThan(polls / 2);
    } finally {
      await chain.automine(true);
      await chain.rpc('evm_mine');
    }
    await rig.services.engine.idle();
    expect(rig.job(plan.id).status).toBe('completed');
  });

  it('a receipt that disappears again (reorganised block) is not taken as the result', async () => {
    rig.configure({ batch: { confirmations: 3 } });
    await chain.setBalance(w.address, BNB / 100n);
    const plan = await rig.plan(usdt, [w], dest.address, { mode: 'fixed', fixedAmount: 10n * USDT });
    let answers = 0;
    let gone = true;
    proxy.intercept = (c) => {
      if (c.method !== RECEIPT) return 'pass';
      // Seen once, and missing when it is read again after the confirmations.
      return answers++ > 0 && gone ? { result: null } : 'pass';
    };
    rig.services.engine.start(plan.id);
    await until(() => answers === 1, 'the first receipt');
    await chain.rpc('anvil_mine', ['0x5']);
    await until(() => answers >= 3, 'the second look');
    expect(rig.item(plan.id, w).transferState).toBe('running');
    gone = false;
    const mining = setInterval(() => void chain.rpc('evm_mine').catch(() => undefined), 50);
    try {
      await rig.services.engine.idle();
    } finally {
      clearInterval(mining);
    }
    expect(rig.job(plan.id).status).toBe('completed');
    expect(await chain.tokenBalance(usdt, dest.address)).toBe(10n * USDT);
    expect(await chain.txCount(w.address)).toBe(2);
  });

  it('a result counts only after the confirmations that the settings ask for', async () => {
    rig.configure({ batch: { confirmations: 3 } });
    await chain.setBalance(w.address, BNB / 100n);
    const plan = await rig.plan(usdt, [w], dest.address);
    rig.services.engine.start(plan.id);
    await until(() => proxy.calls.includes(RECEIPT), 'the first receipt');
    await chain.rpc('evm_mine');
    await new Promise((r) => setTimeout(r, 500));
    expect(rig.item(plan.id, w).transferState).toBe('running');
    await chain.rpc('evm_mine');
    await until(() => rig.item(plan.id, w).transferState === 'success', 'the third confirmation');
    const mining = setInterval(() => void chain.rpc('evm_mine').catch(() => undefined), 50);
    try {
      await rig.services.engine.idle();
    } finally {
      clearInterval(mining);
    }
    expect(rig.job(plan.id).status).toBe('completed');
  });
});

describe('shared answers', () => {
  const client = (shareMs: number): ChainClient =>
    new ChainClient(
      new RpcPool({ chainId: 31337, urls: [{ url: proxy.url, custom: true }], timeoutMs: 1000, requestsPerSecond: 200 }),
      'exact',
      shareMs,
    );
  const count = (method: string): number => proxy.calls.filter((m) => m === method).length;

  it('one question for many wallets, asked again when the answer is old', async () => {
    const c = client(150);
    proxy.calls.length = 0;
    const heads = await Promise.all(Array.from({ length: 20 }, () => c.head()));
    expect(new Set(heads).size).toBe(1);
    expect(count('eth_blockNumber')).toBe(1);
    await new Promise((r) => setTimeout(r, 200));
    await c.head();
    expect(count('eth_blockNumber')).toBe(2);
  });

  it('an error is not shared with those who ask later', async () => {
    const c = client(60_000);
    proxy.intercept = (call) => (call.method === 'eth_gasPrice' ? { error: { code: 3, message: 'no' } } : 'pass');
    await expect(c.recentGasPrice()).rejects.toThrow('no');
    proxy.intercept = () => 'pass';
    expect(await c.recentGasPrice()).toBeGreaterThanOrEqual(0n);
  });

  it('a balance is never read at a block older than the last receipt', async () => {
    const c = client(60_000);
    await c.head();
    await chain.setBalance(w.address, 7n);
    await chain.rpc('evm_mine');
    c.noteBlock(await c.blockNumber());
    expect(await c.nativeBalance(w.address)).toBe(7n);
  });
});
