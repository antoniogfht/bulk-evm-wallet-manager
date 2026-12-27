/** What disturbs a running batch: locked wallets, a dead RPC, gas prices, a drained wallet; and how the RPC layer handles errors. */

import { describe, expect, it } from 'vitest';
import { transferData } from '../../server/core/chain.ts';
import { RpcPool } from '../../server/core/rpc.ts';
import { chain, dest, proxy, rig, usdt, USDT, useFaultyChain, w } from '../helpers/faultyChain.ts';
import { newWallet, newWallets, until } from '../helpers/rig.ts';
import { GWEI } from '../helpers/testchain.ts';

useFaultyChain();

const isSend = (c: { method: string }): boolean => c.method === 'eth_sendRawTransaction';

describe('locking the wallets during a batch', () => {
  it('pauses at a safe point, wipes the keys, and resumes without duplicates after reopening', async () => {
    const more = newWallets(3);
    await rig.importWallets(more);
    for (const m of more) await chain.mint(usdt, m.address, USDT);
    await rig.services.vault.enableEncryption('test-Password-123');
    const plan = await rig.plan(usdt, [w, ...more], dest.address, { concurrency: 2 });
    rig.services.engine.start(plan.id);
    await until(() => rig.services.store.countTxs(31337).pending > 0, 'a pending transaction');
    await expect(rig.services.lock(false)).rejects.toThrow(/batch is running/);
    await rig.services.lock(true);
    expect(rig.services.vault.size).toBe(0);
    expect(rig.job(plan.id).status).toBe('interrupted');
    const frozen = await chain.txCount(rig.master.address);
    await new Promise((r) => setTimeout(r, 300));
    expect(await chain.txCount(rig.master.address)).toBe(frozen);

    expect(() => rig.services.engine.resume(plan.id)).toThrow(/Unlock/);
    await rig.services.unlock('test-Password-123');
    rig.services.engine.resume(plan.id);
    await rig.services.engine.idle();
    expect(rig.job(plan.id).status).toBe('completed');
    expect(await chain.tokenBalance(usdt, dest.address)).toBe(103n * USDT);
    expect(await chain.txCount(rig.master.address)).toBe(4);
  }, 90_000);
});

describe('the RPC dies during a batch', () => {
  it('locking still removes the private keys within seconds', async () => {
    const plan = await rig.plan(usdt, [w], dest.address);
    proxy.intercept = () => 'hang';
    rig.services.engine.start(plan.id);
    await new Promise((r) => setTimeout(r, 100));
    const started = Date.now();
    await rig.services.lock(true);
    expect(Date.now() - started).toBeLessThan(6000);
    expect(rig.services.vault.size).toBe(0);
    expect(rig.job(plan.id).status).toBe('interrupted');
    expect(rig.item(plan.id, w).status).toBe('queued');
  });
});

describe('gas price changes', () => {
  it('a small rise after funding uses the buffer, no extra funding', async () => {
    let price = GWEI;
    proxy.intercept = (c) => {
      if (isSend(c)) price = (GWEI * 110n) / 100n;
      return c.method === 'eth_gasPrice' ? { result: `0x${price.toString(16)}` } : 'pass';
    };
    const job = await rig.execute((await rig.plan(usdt, [w], dest.address)).id);
    expect(job.status).toBe('completed');
    expect(job.items[0]?.txs.filter((t) => t.purpose === 'fund')).toHaveLength(1);
  });

  it('a price that doubles after funding: funds the difference and finishes', async () => {
    let price = GWEI;
    let funded = 0;
    proxy.intercept = (c) => {
      if (isSend(c)) {
        price = 2n * GWEI;
        funded ||= Date.now();
      }
      // The app reuses a gas price for a moment. The funding is confirmed only after that, as on a real network.
      if (c.method === 'eth_getTransactionReceipt' && Date.now() - funded < 200) return { result: null };
      return c.method === 'eth_gasPrice' ? { result: `0x${price.toString(16)}` } : 'pass';
    };
    const job = await rig.execute((await rig.plan(usdt, [w], dest.address)).id);
    expect(job.status).toBe('completed');
    expect(job.items[0]?.txs.filter((t) => t.purpose === 'fund')).toHaveLength(2);
    expect(await chain.balance(w.address)).toBe(0n);
  });
});

describe('a source wallet is drained by a gas bot', () => {
  it('notices that the BNB is gone and never funds it again', async () => {
    proxy.intercept = (c) =>
      c.method === 'eth_getBalance' && String(c.params[0]).toLowerCase() === w.address.toLowerCase()
        ? { result: '0x0' }
        : 'pass';
    const job = await rig.execute((await rig.plan(usdt, [w], dest.address)).id);
    expect(job.items[0]?.status).toBe('failed');
    expect(job.items[0]?.reason).toContain('may be leaked');
    expect(await chain.txCount(rig.master.address)).toBe(1);
  });
});

describe('RPC layer', () => {
  const pool = (urls: string[], timeoutMs = 1000): RpcPool =>
    new RpcPool({
      chainId: 31337,
      urls: urls.map((url) => ({ url, custom: true })),
      timeoutMs,
      requestsPerSecond: 200,
    });

  it('timeouts and rate limits: switches to another endpoint', async () => {
    for (const fault of ['hang', { error: { code: -32005, message: 'rate limit exceeded' } }, { status: 503 }] as const) {
      proxy.intercept = () => fault;
      expect(Number(await pool([proxy.url, chain.url]).request('eth_chainId'))).toBe(31337);
    }
  });

  it('every endpoint fails: clear error that does not reveal URLs', async () => {
    proxy.intercept = () => 'hang';
    const p = pool([`${proxy.url}/v1/API_KEY_BI_MAT`], 1000);
    const err = await p.request('eth_blockNumber').catch((e: unknown) => e as Error);
    expect((err as Error).message).toContain('Could not connect to any RPC');
    expect((err as Error).message).not.toContain('API_KEY_BI_MAT');
  });

  it('refuses an endpoint with a wrong chain ID, also when broadcasting', async () => {
    proxy.intercept = (c) => (c.method === 'eth_chainId' ? { result: '0x1' } : 'pass');
    const p = pool([proxy.url]);
    await expect(p.request('eth_blockNumber')).rejects.toThrow(/Wrong network/);
    expect((await p.broadcast('0x00')).kind).toBe('rejected');
    expect(proxy.calls).not.toContain('eth_sendRawTransaction');
    const { endpoints } = await p.probe();
    expect(endpoints[0]).toMatchObject({ healthy: false });
    expect(endpoints[0]?.error).toContain('chain ID 1');
  });

  it('a revert is not mistaken for a network error', async () => {
    const before = proxy.calls.length;
    await expect(
      pool([proxy.url, chain.url]).request('eth_call', [
        { from: newWallet().address, to: usdt, data: transferData(dest.address, 1n) },
        'latest',
      ]),
    ).rejects.toThrow(/revert/i);
    expect(proxy.calls.slice(before).filter((m) => m === 'eth_call')).toHaveLength(1);
  });
});
