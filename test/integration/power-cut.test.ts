/** The computer loses power in the middle of a batch. Nothing may be sent twice after the app is opened again. */

import { describe, expect, it } from 'vitest';
import { chain, crashDirs, dest, proxy, rig, usdt, USDT, useFaultyChain, w } from '../helpers/faultyChain.ts';
import { until } from '../helpers/rig.ts';

useFaultyChain();

const isSend = (c: { method: string }): boolean => c.method === 'eth_sendRawTransaction';

describe('power cut halfway', () => {
  /** Takes a disk snapshot right when a transaction of type `purpose` is sent to the node, then abandons the old process. */
  async function crashWhenSending(
    planId: string,
    purpose: 'fund' | 'transfer' | 'sweep',
    reachesNode: boolean,
  ): Promise<void> {
    let dir: string | null = null;
    proxy.intercept = (c) => {
      if (dir) return 'hang';
      if (!isSend(c)) return 'pass';
      const signed = rig.services.store.unresolvedTxs().find((t) => t.status === 'signed');
      if (signed?.purpose !== purpose) return 'pass';
      dir = rig.snapshotDisk();
      return reachesNode ? 'swallow' : 'hang';
    };
    rig.services.engine.start(planId);
    await until(() => dir !== null, `the ${purpose} to be sent`);
    await new Promise((r) => setTimeout(r, 200));
    const old = rig.services;
    crashDirs.push(dir as unknown as string);
    await rig.rebootFrom(dir as unknown as string, chain.url);
    await old.close();
  }

  it.each([
    ['fund', false],
    ['fund', true],
    ['transfer', false],
    ['transfer', true],
    ['sweep', false],
    ['sweep', true],
  ] as const)('closed at the moment of sending %s (node received it: %s): recovers without duplicates or gaps', async (purpose, reached) => {
    const plan = await rig.plan(usdt, [w], dest.address, { mode: 'fixed', fixedAmount: 10n * USDT });
    await crashWhenSending(plan.id, purpose, reached);

    // After reopening: no keys yet, nothing runs by itself, but the on-chain check is already done.
    expect(rig.job(plan.id).status).toBe('interrupted');
    const before = await chain.txCount(w.address);
    await rig.services.engine.reconcile();
    expect(await chain.txCount(w.address)).toBe(before);
    expect(() => rig.services.engine.resume(plan.id)).toThrow(/private key/);

    await rig.importWallets([w]);
    await rig.services.setMaster({ privateKey: rig.master.hex });
    rig.services.engine.resume(plan.id);
    await rig.services.engine.idle();

    const job = rig.job(plan.id);
    expect(job.status).toBe('completed');
    expect(await chain.tokenBalance(usdt, dest.address)).toBe(10n * USDT);
    expect(await chain.balance(w.address)).toBe(0n);
    expect(await chain.txCount(w.address)).toBe(2);
    expect(await chain.txCount(rig.master.address)).toBe(1);
    for (const p of ['fund', 'transfer', 'sweep']) {
      expect(job.items[0]?.txs.filter((t) => t.purpose === p && t.status === 'success'), p).toHaveLength(1);
    }
    expect(rig.services.store.unresolvedTxs()).toHaveLength(0);
  });

  it('stores no private key in the database; signed transactions are deleted once they have a result', async () => {
    const plan = await rig.plan(usdt, [w], dest.address);
    await rig.execute(plan.id);
    const rows = rig.services.db.prepare('SELECT raw FROM txs').all() as { raw: string | null }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.raw === null)).toBe(true);
  });
});
