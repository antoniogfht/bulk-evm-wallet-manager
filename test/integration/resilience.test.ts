/** RPC failures and protection against duplicates. These are the cases where money is lost most easily. */

import { describe, expect, it } from 'vitest';
import { chain, dest, proxy, rig, usdt, USDT, useFaultyChain, w } from '../helpers/faultyChain.ts';
import { newWallet, until } from '../helpers/rig.ts';
import { BNB } from '../helpers/testchain.ts';

useFaultyChain();

const isSend = (c: { method: string }): boolean => c.method === 'eth_sendRawTransaction';

describe('broadcast with an unknown result', () => {
  it('the node receives the transaction but does not answer: tracks it by hash and never sends a second one', async () => {
    proxy.intercept = (c) => (isSend(c) ? 'swallow' : 'pass');
    const plan = await rig.plan(usdt, [w], dest.address, { mode: 'fixed', fixedAmount: 10n * USDT });
    const job = await rig.execute(plan.id);
    expect(job.status).toBe('completed');
    // Fixed amount: a duplicate would show up at once in the destination balance.
    expect(await chain.tokenBalance(usdt, dest.address)).toBe(10n * USDT);
    expect(await chain.txCount(w.address)).toBe(2);
    expect(await chain.txCount(rig.master.address)).toBe(1);
  });

  it('the first broadcast is lost: broadcasts that same transaction again', async () => {
    let drops = 0;
    proxy.intercept = (c) => (isSend(c) && drops++ === 0 ? 'hang' : 'pass');
    const plan = await rig.plan(usdt, [w], dest.address, { mode: 'fixed', fixedAmount: 10n * USDT });
    const job = await rig.execute(plan.id);
    expect(job.status).toBe('completed');
    expect(await chain.tokenBalance(usdt, dest.address)).toBe(10n * USDT);
    expect(job.items[0]?.txs).toHaveLength(3);
  });

  it('running out of waiting time means Pending, not Failed; continues when a result arrives later', async () => {
    rig.configure({ batch: { receiptTimeoutSec: 15 } });
    let hideReceipts = false;
    proxy.intercept = (c) => {
      if (hideReceipts && c.method === 'eth_getTransactionReceipt') return { result: null };
      if (hideReceipts && c.method === 'eth_getTransactionCount') return { result: '0x0' };
      return 'pass';
    };
    await chain.setBalance(w.address, BNB / 100n);
    const plan = await rig.plan(usdt, [w], dest.address, { mode: 'fixed', fixedAmount: 10n * USDT });
    hideReceipts = true;
    const waiting = await rig.execute(plan.id);
    expect(waiting.status).toBe('partial');
    expect(waiting.items[0]).toMatchObject({ status: 'pending', transferState: 'running' });
    expect(await chain.tokenBalance(usdt, dest.address)).toBe(10n * USDT);

    hideReceipts = false;
    await rig.services.engine.reconcile();
    expect(rig.item(plan.id, w)).toMatchObject({ status: 'queued', transferState: 'success' });
    rig.services.engine.resume(plan.id);
    await rig.services.engine.idle();
    expect(rig.job(plan.id).status).toBe('completed');
    expect(await chain.tokenBalance(usdt, dest.address)).toBe(10n * USDT);
    expect(await chain.balance(w.address)).toBe(0n);
  });
});

describe('the nonce is taken by a transaction from outside the app', () => {
  it('concludes "unknown", stops and makes the user confirm before sending again', async () => {
    await chain.setBalance(w.address, BNB / 100n);
    const plan = await rig.plan(usdt, [w], dest.address, { mode: 'fixed', fixedAmount: 10n * USDT });
    proxy.intercept = (c) => (isSend(c) ? 'hang' : 'pass');
    rig.services.engine.start(plan.id);
    await until(() => rig.services.store.unresolvedTxs({ from: w.address }).length > 0, 'the transaction to be signed');
    // Meanwhile the user sends BNB from this wallet with MetaMask and uses nonce 0.
    await chain.sendAs(w.address, newWallet().address, '0x', 1n);
    await rig.services.engine.idle();

    expect(rig.item(plan.id, w)).toMatchObject({ status: 'review', transferState: 'unknown', sweepState: 'skipped' });
    proxy.intercept = () => 'pass';
    expect(() => rig.services.engine.retry(plan.id, null, false)).toThrow(/block explorer/);
    rig.services.engine.retry(plan.id, null, true);
    await rig.services.engine.idle();
    expect(rig.job(plan.id).status).toBe('completed');
    expect(await chain.tokenBalance(usdt, dest.address)).toBe(10n * USDT);
  });
});
