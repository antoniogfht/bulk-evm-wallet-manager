/** Scans of many wallets, and RPCs that make them difficult. */

import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Address } from '../../shared/types.ts';
import { addGasBomb, chain, mainnet, proxied, readsIn, rows, tokenIn, useMainnetChain, watch } from '../helpers/mainnet.ts';
import { ALL } from '../helpers/rig.ts';
import type { Interceptor } from '../helpers/testchain.ts';

useMainnetChain();

describe('a scan of many wallets', () => {
  it.each([
    ['with an error', { error: { code: -32000, message: 'out of gas' } }],
    ['as too large', { status: 413 }],
  ])('when an RPC refuses 1,000 balances per request %s, finds the size it accepts and keeps to it', async (_how, refusal) => {
    const sizes: number[] = [];
    const proxy = await proxied((call) => {
      const { length } = readsIn(call);
      if (length > 0) sizes.push(length);
      return length > 300 ? refusal : 'pass';
    });
    const s = mainnet([proxy.url]);
    const [first] = watch(s, 9000) as [Address];
    await chain.setBalance(first, 3n);
    await s.portfolio.scan(56);
    expect(s.portfolio.scanState).toMatchObject({ error: null, warnings: [], done: 9000 });
    expect(s.portfolio.unreadCount(56)).toBe(0);
    expect(s.portfolio.portfolio(56).nativeTotal).toBe('3');
    // Four requests run at the same time, and each of them has to find out: 1,000, then 500 twice.
    expect(sizes.filter((n) => n > 300).length).toBeLessThanOrEqual(12);
    sizes.length = 0;
    await s.portfolio.scan(56);
    expect(Math.max(...sizes)).toBe(250);
  });

  it('shares the work between the RPCs, and leaves one alone that refuses', async () => {
    let refusals = 0;
    const limited: Interceptor = (call) => {
      if (readsIn(call).length === 0) return 'pass';
      refusals++;
      return { status: 429 };
    };
    const [a, b, c] = [await proxied(), await proxied(), await proxied(limited)];
    const s = mainnet([a.url, b.url, c.url]);
    watch(s, 20_000);
    await s.portfolio.scan(56);
    expect(s.portfolio.scanState).toMatchObject({ error: null, warnings: [], done: 20_000 });
    const answered = [a, b].map((p) => p.calls.filter((m) => m === 'eth_call').length);
    expect(answered.reduce((x, y) => x + y, 0)).toBe(20);
    expect(Math.min(...answered)).toBeGreaterThanOrEqual(5);
    // The requests that were already under way at the first refusal, and hardly any after that.
    expect(refusals).toBeGreaterThan(0);
    expect(refusals).toBeLessThanOrEqual(6);
  });

  it('an RPC that fails for a moment costs no balance', async () => {
    let failures = 5;
    const proxy = await proxied((call) => (readsIn(call).length > 0 && failures-- > 0 ? { status: 503 } : 'pass'));
    const s = mainnet([proxy.url]);
    watch(s, 5000);
    await s.portfolio.scan(56);
    expect(s.portfolio.scanState).toMatchObject({ error: null, warnings: [], done: 5000 });
    expect(s.portfolio.unreadCount(56)).toBe(0);
  });

  it('waits when an RPC allows only some requests per time, and does not ask for less at once', async () => {
    const sizes: number[] = [];
    let closedUntil = 0;
    let left = 3;
    const proxy = await proxied((call) => {
      const { length } = readsIn(call);
      if (length === 0) return 'pass';
      if (left-- === 0) closedUntil = Date.now() + 5000;
      if (Date.now() < closedUntil) return { error: { code: -32005, message: 'daily request count exceeded, request rate limited' } };
      sizes.push(length);
      return 'pass';
    });
    const s = mainnet([proxy.url]);
    watch(s, 9000);
    await s.portfolio.scan(56);
    expect(s.portfolio.scanState).toMatchObject({ error: null, warnings: [], done: 9000 });
    expect(sizes).toEqual(Array.from({ length: 9 }, () => 1000));
  });

  it('when the connection is lost halfway, what was read stays, and the rest is named and can be read later', async () => {
    let answers = 3;
    const proxy = await proxied((call) => {
      const alive = answers > 0;
      if (readsIn(call).length > 0) answers--;
      return alive ? 'pass' : { status: 503 };
    });
    const s = mainnet([proxy.url]);
    watch(s, 9000);
    await s.portfolio.scan(56);
    const { done, error, warnings } = s.portfolio.scanState;
    expect({ done, error }).toEqual({ done: 3000, error: null });
    expect(warnings[0]).toMatch(/^Wallets that could not be read: 6000\/9000\. Could not connect to any RPC/);
    expect(s.portfolio.unreadCount(56)).toBe(6000);
    expect(s.portfolio.listWallets(56, { ...ALL, unread: true, sort: 'index', desc: false }).total).toBe(6000);
    answers = Infinity;
    // The app checks its RPCs every 20 seconds, and this ends their pause.
    await s.probeNetwork();
    await s.portfolio.scan(56, { unread: true });
    expect(s.portfolio.unreadCount(56)).toBe(0);
  });

  it('a token contract that stopped working hardly slows the scan down', async () => {
    let requests = 0;
    const proxy = await proxied((call) => {
      if (readsIn(call).length > 0) requests++;
      return 'pass';
    });
    const s = mainnet([proxy.url]);
    watch(s, 4000);
    await addGasBomb(s);
    await s.portfolio.scan(56);
    expect(rows(s).every((r) => r.bnb === '0' && r.scanError !== null)).toBe(true);
    expect(s.portfolio.scanState.warnings).toEqual(['Wallets whose BOMB balance could not be read: 4000 (keeping the old balances)']);
    expect(requests).toBeLessThan(200);
  });

  it('imports 20,000 keys and reads their balances', async () => {
    const s = mainnet();
    const keys = Array.from({ length: 20_000 }, () => randomBytes(32).toString('hex'));
    const text = keys.map((k, i) => (i % 3 === 0 ? `0x${k},Wallet ${i}` : k)).join('\n');
    expect(await s.importWallets(text, true)).toMatchObject({ added: 20_000, errorCount: 0 });
    expect(s.portfolio.walletCount).toBe(0);
    expect(await s.importWallets(text, false)).toMatchObject({ added: 20_000, duplicates: 0, errorCount: 0 });
    const wallets = s.portfolio.walletAddresses();
    expect(new Set(wallets).size).toBe(20_000);
    // In the order of the file, and each key with its own address and label.
    expect(s.vault.withKey(wallets[12_345] as Address, (k) => Buffer.from(k).toString('hex'))).toBe(keys[12_345]);
    expect(s.portfolio.label(wallets[12_345] as Address)).toBe('Wallet 12345');

    const t = await chain.deploy('TestToken', ['Many', 'MANY', 18]);
    await chain.mint(t, wallets[19_999] as Address, 8n);
    await chain.setBalance(wallets[0] as Address, 6n);
    await s.portfolio.addToken(56, t);
    await s.portfolio.scan(56);
    expect(s.portfolio.unreadCount(56)).toBe(0);
    expect(tokenIn(s, t)).toMatchObject({ total: '8', holderCount: 1 });
    expect(s.portfolio.portfolio(56).nativeTotal).toBe('6');
    expect(await s.importWallets(text, false)).toMatchObject({ added: 0, duplicates: 20_000 });
  });
});
