/** Previews and batches with more wallets than can be checked one by one. */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mapLimit } from '../../server/core/sync.ts';
import type { Address, JobItemFilter, PlanProgress } from '../../shared/types.ts';
import { ALL, newWallet, newWallets, Rig, until } from '../helpers/rig.ts';
import type { TestWallet } from '../helpers/rig.ts';
import { BNB, FaultyRpc, TestChain } from '../helpers/testchain.ts';

const COUNT = 1200;
const EMPTY = 5;
const DELEGATED = 777;

let chain: TestChain;
let token: Address;
let wallets: TestWallet[];
let proxy: FaultyRpc;
let rig: Rig;

beforeAll(async () => {
  chain = await TestChain.start();
  token = await chain.deploy('TestToken', ['Test USD', 'TUSD', 18]);
  wallets = newWallets(COUNT);
  await mapLimit(wallets, 20, async (w, i) => {
    if (i !== EMPTY) await chain.rpc('anvil_dealERC20', [w.address, token, `0x${(i + 1).toString(16)}`]);
  });
  await chain.rpc('anvil_setCode', [wallets[DELEGATED]?.address, `0xef0100${'11'.repeat(20)}`]);
});
afterAll(() => chain.stop());
beforeEach(async () => {
  proxy = await FaultyRpc.start(chain.url);
  rig = new Rig(chain, proxy.url);
  await rig.setupMaster(100n * BNB);
});
afterEach(async () => {
  proxy.intercept = () => 'pass';
  await rig.dispose();
  await proxy.stop();
});

const request = (sources: TestWallet[], destination: Address) => ({
  token,
  sources: sources.map((w) => w.address),
  destination,
  mode: 'max' as const,
  fixedAmount: null,
  minBalance: null,
  autoFund: true,
  autoSweep: true,
  concurrency: 20,
});

describe('a preview of 1,200 wallets', () => {
  beforeEach(() => rig.importWallets(wallets));

  it('reads every balance and finds every delegated wallet, but simulates the transfer of only 500', async () => {
    const progress: PlanProgress[] = [];
    const before = proxy.calls.length;
    const id = await rig.services.planner.planTransfer(31337, request(wallets, newWallet().address), {
      onProgress: (p) => progress.push(p),
    });
    const plan = rig.job(id);
    expect(plan.totals).toMatchObject({ items: COUNT, eligible: COUNT - 1, ineligible: 1 });
    expect(plan.totalAmount).toBe(((COUNT * (COUNT + 1)) / 2 - (EMPTY + 1)).toString());
    expect(plan.items[EMPTY]).toMatchObject({ status: 'ineligible', reason: 'No TUSD in this wallet' });
    expect(plan.items.filter((i) => i.warning).map((i) => i.wallet)).toEqual([wallets[DELEGATED]?.address]);
    expect(plan.warnings[0]).toContain('only 500 of 1199 wallets were checked one by one');

    const calls = proxy.calls.slice(before);
    expect(calls.filter((m) => m === 'eth_estimateGas').length).toBeLessThan(510);
    expect(calls.filter((m) => m === 'eth_call').length).toBeLessThan(20);
    // Wallets that were not asked themselves count with the most expensive answer.
    const limits = plan.items.filter((i) => i.gasLimit).map((i) => Number(i.gasLimit));
    expect(limits).toHaveLength(COUNT - 1);
    expect(limits.filter((n) => n === Math.max(...limits)).length).toBeGreaterThanOrEqual(COUNT - 1 - 500);

    expect(progress[0]).toEqual({ phase: 'balances', done: 0, total: COUNT });
    expect(progress).toContainEqual({ phase: 'balances', done: COUNT, total: COUNT });
    expect(progress.at(-1)).toEqual({ phase: 'checks', done: 500, total: 500 });
  });

  it.each([
    ['while balances are read', (c: { method: string; to: boolean }) => c.method === 'eth_call' && c.to],
    ['while codes are read', (c: { method: string; to: boolean }) => c.method === 'eth_call' && !c.to],
    ['during the checks', (c: { method: string; to: boolean }) => c.method === 'eth_estimateGas'],
  ])('can be stopped %s, and leaves no draft behind', async (_when, isStuck) => {
    let stuck = 0;
    let after = 20;
    proxy.intercept = ({ method, params }) => {
      if (!isStuck({ method, to: Boolean((params[0] as { to?: string } | undefined)?.to) })) return 'pass';
      if (method === 'eth_estimateGas' && after-- > 0) return 'pass';
      stuck++;
      return 'hang';
    };
    const { services } = rig;
    const outcome = services
      .preview((run) => services.planner.planTransfer(31337, request(wallets, newWallet().address), run))
      .then(() => 'finished', (err: unknown) => (err as { code?: string }).code);
    await until(() => stuck > 0, 'the preview to wait for an answer');
    expect(services.previewProgress).not.toBeNull();
    const started = Date.now();
    services.stopPreview();
    expect(await outcome).toBe('STOPPED');
    expect(Date.now() - started).toBeLessThan(1500);
    expect(services.previewProgress).toBeNull();
    expect(services.db.prepare('SELECT COUNT(*) AS n FROM jobs').get()).toEqual({ n: 0 });
  });

  it('a new preview replaces the one that is still being worked out', async () => {
    const { services } = rig;
    const plan = (sources: TestWallet[]): Promise<string> =>
      services.preview((run) => services.planner.planTransfer(31337, request(sources, newWallet().address), run));
    const first = plan(wallets).then(() => 'finished', (err: unknown) => (err as { code?: string }).code);
    const second = await plan(wallets.slice(0, 10));
    expect(await first).toBe('STOPPED');
    expect(rig.job(second).totals.items).toBe(10);
    expect(services.db.prepare('SELECT COUNT(*) AS n FROM jobs').get()).toEqual({ n: 1 });
  });
});

it('a batch of 300 wallets: cancel halfway, run the rest later, and every wallet sends exactly once', async () => {
  const sources = newWallets(300);
  const destination = newWallet().address;
  await rig.importWallets(sources);
  await mapLimit(sources, 20, (w) => chain.setBalance(w.address, BNB / 100n));
  const { engine, store } = rig.services;
  const plan = await rig.planNative(sources, destination, { concurrency: 20 });
  expect(plan.totals.eligible).toBe(300);
  engine.start(plan.id);
  await until(() => (store.view(plan.id)?.totals.completed ?? 0) >= 40, 'the first 40 wallets');
  await engine.cancel(plan.id);
  await engine.idle();
  const stopped = rig.job(plan.id);
  expect(stopped.status).toBe('cancelled');
  expect(stopped.totals.cancelled).toBeGreaterThan(0);
  expect(stopped.totals.completed + stopped.totals.cancelled).toBe(300);
  expect(stopped.totals).toMatchObject({ retryable: stopped.totals.cancelled, unfinished: 0 });

  engine.retry(plan.id, null, false);
  await engine.idle();
  const done = rig.job(plan.id);
  expect(done.status).toBe('completed');
  expect(done.totals.completed).toBe(300);
  expect(done.items.flatMap((i) => i.txs)).toHaveLength(300);
  const paid = 300n * (BNB / 100n) - BigInt(done.actualGasFee);
  expect(await chain.balance(destination)).toBe(paid);
  expect(done.movedAmount).toBe(paid.toString());
}, 240_000);

it('shows a batch page by page, with totals over all of it', () => {
  const { store, portfolio } = rig.services;
  const [a, b, c, d, e, f] = newWallets(6).map((w) => w.address) as [Address, Address, Address, Address, Address, Address];
  const huge = 10n ** 30n;
  const id = store.createJob(
    { chainId: 31337, kind: 'transfer', token: null, destination: a, mode: 'max', fixedAmount: null, minBalance: null, autoFund: true, autoSweep: true, concurrency: 1, funding: null, warnings: [] },
    [
      { wallet: a, amount: huge.toString() },
      { wallet: b, amount: '1', status: 'ineligible', reason: 'x' },
      { wallet: c, amount: '2', warning: 'careful' },
      { wallet: d, amount: '3' },
      { wallet: e, amount: '4' },
      { wallet: f, amount: '5' },
    ],
  );
  portfolio.addWallets([{ address: d, label: 'Cold Storage' }]);
  expect(store.view(id)).toMatchObject({
    totalAmount: (huge + 14n).toString(),
    movedAmount: '0',
    totals: { items: 6, eligible: 5, ineligible: 1, withIssues: 2, completed: 0, unfinished: 0 },
  });

  const ids = store.items(id).map((i) => i.id);
  const patch = (i: number, p: Parameters<typeof store.patchItem>[1]): void => store.patchItem(ids[i] as number, p);
  patch(0, { status: 'completed', received_amount: huge.toString() });
  patch(2, { status: 'processing' });
  // Its token has left, only the sweep failed.
  patch(3, { status: 'failed', transfer_state: 'success', received_amount: '3' });
  // Funded with gas, but its token is still there.
  patch(4, { status: 'cancelled', fund_state: 'success' });
  patch(5, { status: 'skipped' });
  expect(store.view(id)).toMatchObject({
    movedAmount: (huge + 3n).toString(),
    totals: { completed: 1, failed: 1, skipped: 1, cancelled: 1, inProgress: 1, retryable: 2, unfinished: 1, unswept: 1, stranded: 1 },
  });

  const shown = (filter: JobItemFilter, search?: string): Address[] => store.viewItems(id, { ...ALL, filter, search }).rows.map((i) => i.wallet);
  expect(shown('all')).toEqual([a, b, c, d, e, f]);
  expect(shown('eligible')).toEqual([a, c, d, e, f]);
  expect(shown('issues')).toEqual([b, c]);
  expect(shown('failed')).toEqual([d, e]);
  expect(shown('active')).toEqual([c]);
  expect(shown('done')).toEqual([a, f]);
  expect(shown('all', ' STORAGE')).toEqual([d]);
  expect(shown('all', e.slice(4, 20).toUpperCase())).toEqual([e]);
  expect(shown('failed', a)).toEqual([]);
  expect(store.viewItems(id, { filter: 'all', limit: 2, offset: 4 })).toMatchObject({ total: 6, rows: [{ wallet: e }, { wallet: f }] });
  expect(store.viewItems(id, { ...ALL, filter: 'all' }).rows[3]?.label).toBe('Cold Storage');
});
