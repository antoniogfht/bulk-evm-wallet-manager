/** Balances of the coin and the typed-in tokens, the token list, the wallet list and prices. */

import { beforeEach, describe, expect, it } from 'vitest';
import { getAddress } from 'viem';
import { DEFAULT_TOKENS } from '../../server/core/defaultTokens.ts';
import { MAX_TOKENS } from '../../server/core/portfolio.ts';
import { fetchPrices } from '../../server/core/prices.ts';
import type { FetchLike } from '../../server/core/prices.ts';
import type { Services } from '../../server/services.ts';
import type { Address, Holding, HoldingQuery, Paged, WalletPageQuery } from '../../shared/types.ts';
import { addGasBomb, chain, json, load, mainnet, noPrices, open, proxied, readsIn, rows, scanned, tokenIn, useMainnetChain, watch } from '../helpers/mainnet.ts';
import { ALL, newWallet, newWallets, Rig, until, walletRows } from '../helpers/rig.ts';
import type { TestWallet } from '../helpers/rig.ts';
import { BNB, TestChain } from '../helpers/testchain.ts';

const BSC_PRICES = { coin: 'binancecoin', llama: 'bsc', dex: 'bsc' };
const MULTICALL = '0xca11bde05977b3631167028862be2a173976ca11';
const noNetwork: FetchLike = async () => json({ error: 'offline' }, 503);

useMainnetChain();

describe('balance scan', () => {
  it('reads the coin and tokens with different decimals correctly and totals them per token', async () => {
    const s = mainnet();
    const [a, b] = newWallets(2) as [TestWallet, TestWallet];
    await load(s, [a, b]);
    const t6 = await chain.deploy('LegacyToken');
    const t18 = await chain.deploy('TestToken', ['Alpha', 'ALP', 18]);
    await chain.mint(t6, a.address, 1_500_000n);
    await chain.mint(t6, b.address, 1n);
    await chain.mint(t18, a.address, 123_456_789_012_345_678_901n);
    await chain.setBalance(a.address, BNB + 1n);
    const { added } = await s.portfolio.addTokens(56, [t6, t18]);
    expect(new Map(added.map((t) => [t.symbol, t.decimals]))).toEqual(new Map([['LEG', 6], ['ALP', 18]]));
    await s.portfolio.scan(56);

    expect(tokenIn(s, t6)).toMatchObject({ symbol: 'LEG', name: 'Legacy Token', total: '1500001', holderCount: 2 });
    expect(tokenIn(s, t18)).toMatchObject({ total: '123456789012345678901', holderCount: 1 });
    expect(s.portfolio.portfolio(56)).toMatchObject({ nativeTotal: (BNB + 1n).toString(), nativeHolderCount: 1 });
    expect(rows(s)).toMatchObject([
      { bnb: (BNB + 1n).toString(), tokenCount: 2, scanError: null },
      { bnb: '0', tokenCount: 1, scanError: null },
    ]);
    expect(s.portfolio.scanState).toMatchObject({ chainId: 56, done: 2, total: 2, error: null, warnings: [], phase: 'Done' });
  });

  it('asks only for the coin and the contracts that were typed in, and tells no price service about a wallet', async () => {
    const targets = new Set<string>();
    const proxy = await proxied((call) => {
      for (const { target } of readsIn(call)) targets.add(target);
      return 'pass';
    });
    const outside: string[] = [];
    const s = mainnet([proxy.url], async (url, init) => {
      outside.push((url + String(init?.body ?? '')).toLowerCase());
      return noPrices(url, init);
    });
    const w = newWallet();
    await load(s, [w]);
    const typed = await chain.deploy('TestToken', ['Typed', 'TYPED', 18]);
    const airdropped = await chain.deploy('TestToken', ['Airdrop', 'DROP', 18]);
    for (const t of [typed, airdropped]) await chain.mint(t, w.address, 5n);
    await s.portfolio.scan(56);
    expect([...targets]).toEqual([MULTICALL]);

    await s.portfolio.addToken(56, typed);
    targets.clear();
    await s.portfolio.scan(56);
    expect(targets).toEqual(new Set([MULTICALL, typed.toLowerCase()]));
    expect(s.portfolio.portfolio(56).tokens.map((t) => t.symbol)).toEqual(['TYPED']);
    expect(new Set(outside.map((r) => new URL(r).host))).toEqual(new Set(['coins.llama.fi', 'api.dexscreener.com']));
    for (const r of outside) {
      expect(r).not.toContain(w.address.toLowerCase());
      expect(r).not.toContain(w.hex.slice(2));
    }
  });

  it('a malicious token that burns all gas does not damage the balances of other tokens', async () => {
    const s = mainnet();
    const w = newWallet();
    await load(s, [w]);
    const good = await chain.deploy('TestToken', ['Good', 'GOOD', 18]);
    await chain.mint(good, w.address, 42n);
    await s.portfolio.addToken(56, good);
    await addGasBomb(s);
    await s.portfolio.scan(56);
    expect(tokenIn(s, good)?.total).toBe('42');
    expect(rows(s)[0]).toMatchObject({ bnb: '0', scanError: 'Tokens that could not be read: 1 (keeping the old balances)' });
    expect(s.portfolio.scanState.warnings).toEqual(['Wallets whose BOMB balance could not be read: 1 (keeping the old balances)']);
  });

  it('when the RPC is lost, keeps the old balances and reports the error instead of showing 0', async () => {
    const proxy = await proxied();
    const s = mainnet([proxy.url]);
    const w = newWallet();
    await load(s, [w]);
    await chain.setBalance(w.address, 777n);
    await s.portfolio.scan(56);
    proxy.intercept = () => ({ status: 503 });
    await s.portfolio.scan(56);
    expect(s.portfolio.scanState.error).toContain('Could not connect to any RPC');
    expect(s.portfolio.scanState.phase).toBe('Failed');
    expect(rows(s)[0]).toMatchObject({ bnb: '777' });
    expect(rows(s)[0]?.scanError).toContain('Could not connect to any RPC');
    expect(s.portfolio.unreadCount(56)).toBe(1);
  });

  it('a network without Multicall3 still reads every balance', async () => {
    const bare = await TestChain.start({ chainId: 56 });
    open.push({ stop: () => bare.stop() });
    await bare.rpc('anvil_setCode', ['0xcA11bde05977b3631167028862bE2a173976CA11', '0x']);
    const s = mainnet([bare.url]);
    const [w] = newWallets(1) as [TestWallet];
    await load(s, [w]);
    watch(s, 60);
    const t = await bare.deploy('TestToken', ['Solo', 'SOLO', 18]);
    await bare.mint(t, w.address, 9n);
    await bare.setBalance(w.address, 5n);
    await s.portfolio.addToken(56, t);
    await s.portfolio.scan(56);
    expect(tokenIn(s, t)?.total).toBe('9');
    expect(rows(s)[0]?.bnb).toBe('5');
    expect(s.portfolio.unreadCount(56)).toBe(0);
  });

  it('wallets are unread until every token on the list was read, also after a token was added or shown again', async () => {
    const s = mainnet();
    const [a] = watch(s, 3) as [Address];
    const t = await chain.deploy('TestToken', ['T', 'TTT', 18]);
    const u = await chain.deploy('TestToken', ['U', 'UUU', 18]);
    await chain.mint(t, a, 5n);
    expect(s.portfolio.unreadCount(56)).toBe(3);
    await s.portfolio.scan(56);
    expect(s.portfolio.unreadCount(56)).toBe(0);

    await s.portfolio.addToken(56, t);
    expect(s.portfolio.unreadCount(56)).toBe(3);
    // Right after a transaction only one token of one wallet is read. That does not make the wallet complete.
    await s.portfolio.refreshPair(56, a, t);
    expect(tokenIn(s, t)?.total).toBe('5');
    expect(s.portfolio.unreadCount(56)).toBe(3);
    s.portfolio.scanUnread(56);
    await scanned(s);
    expect(s.portfolio.unreadCount(56)).toBe(0);

    // A hidden token is not read, and not counted.
    s.portfolio.setHidden(56, t, true);
    expect(s.portfolio.unreadCount(56)).toBe(0);
    await chain.mint(t, a, 1n);
    await s.portfolio.scan(56);
    expect(tokenIn(s, t)).toMatchObject({ hidden: true, total: '5' });
    expect(rows(s)[0]?.tokenCount).toBe(0);
    s.portfolio.setHidden(56, t, false);
    expect(s.portfolio.unreadCount(56)).toBe(3);
    s.portfolio.scanUnread(56);
    await scanned(s);
    expect(tokenIn(s, t)?.total).toBe('6');

    // Wallets read with a token that is gone are complete, but not for the token that comes after it.
    await s.portfolio.addToken(56, u);
    await s.portfolio.scan(56);
    s.portfolio.removeToken(56, u);
    expect(s.portfolio.unreadCount(56)).toBe(0);
    await s.portfolio.addToken(56, u);
    expect(s.portfolio.unreadCount(56)).toBe(3);
  });

  it('wallets and tokens added during a scan are read right after it', async () => {
    const gate: { open?: () => void } = {};
    const opened = new Promise<void>((go) => (gate.open = go));
    let asked = false;
    const s = mainnet([chain.url], async (url, init) => {
      asked = true;
      await opened;
      return noPrices(url, init);
    });
    watch(s, 2);
    s.portfolio.scanUnread(56);
    await until(() => asked, 'the price step');
    const [late] = watch(s, 1) as [Address];
    await chain.setBalance(late, 9n);
    const t = await chain.deploy('TestToken', ['Late', 'LATE', 18]);
    await chain.mint(t, late, 4n);
    await s.portfolio.addToken(56, t);
    s.portfolio.scanUnread(56);
    expect(s.portfolio.unreadCount(56)).toBe(3);
    gate.open?.();
    await until(() => s.portfolio.unreadCount(56) === 0, 'the second scan');
    expect(rows(s)[2]).toMatchObject({ bnb: '9', tokenCount: 1 });
  });

  it('stopping keeps what was read, and the next scan can ask for the rest only', async () => {
    const silent = new Set<string>();
    const asked: string[] = [];
    const proxy = await proxied((call) => {
      const reads = readsIn(call);
      asked.push(...reads.map((r) => r.wallet));
      return reads.some((r) => silent.has(r.wallet)) ? 'hang' : 'pass';
    });
    const s = mainnet([proxy.url]);
    for (const w of watch(s, 3500).slice(2000)) silent.add(w.toLowerCase());
    s.portfolio.startScan(56);
    await until(() => s.portfolio.scanState.done === 2000 && asked.length === 3500, 'the first part of the scan');
    expect(() => s.portfolio.startScan(56)).toThrow('A balance scan is running');
    s.portfolio.stopScan();
    await until(() => !s.portfolio.scanState.running, 'the stop', 1500);
    expect(s.portfolio.scanState).toMatchObject({ phase: 'Stopped', error: null, warnings: [], done: 2000, total: 3500 });
    expect(s.portfolio.unreadCount(56)).toBe(1500);
    expect(rows(s).filter((r) => r.scanError !== null)).toEqual([]);

    const rest = new Set(silent);
    silent.clear();
    asked.length = 0;
    await s.portfolio.scan(56, { unread: true });
    expect(new Set(asked)).toEqual(rest);
    expect(s.portfolio.unreadCount(56)).toBe(0);
  });

  it('wallets deleted during a scan do not come back', async () => {
    const s = mainnet();
    const [gone, stays] = watch(s, 2) as [Address, Address];
    const reader = s.chain(56);
    const read = reader.scanBalances.bind(reader);
    reader.scanBalances = (wallets, assets, onPart, signal) =>
      read(
        wallets,
        assets,
        (part) => {
          s.removeWallets([gone]);
          onPart(part);
        },
        signal,
      );
    await s.portfolio.scan(56);
    expect(s.db.prepare('SELECT address FROM addresses').all()).toEqual([{ address: stays }]);
    expect(s.db.prepare('SELECT address FROM balances JOIN addresses ON id = address_id').all()).toEqual([{ address: stays }]);
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM balances UNION ALL SELECT COUNT(*) FROM wallet_scan').all()).toEqual([{ n: 1 }, { n: 1 }]);
  });

  it('closing the app during a scan ends it at once', async () => {
    const proxy = await proxied((call) => (readsIn(call).length > 0 ? 'hang' : 'pass'));
    const s = mainnet([proxy.url]);
    watch(s, 10);
    s.portfolio.startScan(56);
    await until(() => proxy.calls.includes('eth_call'), 'the request');
    const started = Date.now();
    open.pop();
    await s.close();
    expect(Date.now() - started).toBeLessThan(1500);
  });
});

describe('token list', () => {
  it('takes many contracts at once and says what is wrong with which line, without repeating the text', async () => {
    const s = mainnet();
    const t = await chain.deploy('TestToken', ['T', 'TTT', 18]);
    const notToken = await chain.deploy('MiniMulticall3');
    const secret = newWallet().hex;
    const first = await s.portfolio.addTokens(56, [t.toLowerCase(), secret, newWallet().address, notToken, t]);
    expect(first.added.map((x) => x.address)).toEqual([t]);
    expect(first.errors).toEqual([
      { line: 2, message: 'Invalid contract address' },
      { line: 3, message: 'This address is not a smart contract on the selected network' },
      { line: 4, message: 'This contract does not answer like a token (decimals and balances)' },
    ]);
    expect(JSON.stringify(first)).not.toContain(secret.slice(2, 20));
    expect(await s.portfolio.addTokens(56, [t])).toMatchObject({ added: [], known: [{ address: t }], errors: [] });
    expect(s.portfolio.listTokens(56)).toHaveLength(1);
  });

  it('starts with the built-in tokens, and leaves alone what the user changed', () => {
    const s = mainnet();
    const symbols = (chainId = 56): string[] => s.portfolio.listTokens(chainId).filter((t) => !t.hidden).map((t) => t.symbol);
    s.portfolio.addDefaultTokens();
    expect(symbols()).toEqual(['USDT', 'USDC', 'FDUSD', 'DAI', 'USD1']);
    expect(symbols(204)).toEqual(['USDT', 'FDUSD']);
    expect(symbols(97)).toEqual([]);
    const [usdt, usdc] = s.portfolio.listTokens(56).map((t) => t.address) as [Address, Address];
    s.portfolio.removeToken(56, usdt);
    s.portfolio.setHidden(56, usdc, true);
    s.portfolio.addDefaultTokens();
    expect(symbols()).toEqual(['FDUSD', 'DAI', 'USD1']);
    // A later version brings one more token: only this one is added.
    const extra = { address: newWallet().address, symbol: 'NEW', name: 'New', decimals: 18 };
    s.portfolio.addDefaultTokens(new Map([[56, [...(DEFAULT_TOKENS.get(56) ?? []), extra]]]));
    expect(symbols().sort()).toEqual(['DAI', 'FDUSD', 'NEW', 'USD1']);
  });

  it('keeps a token that the user had added before it became built-in', async () => {
    const s = mainnet();
    const t = await chain.deploy('TestToken', ['T', 'TTT', 18]);
    await s.portfolio.addToken(56, t);
    const before = s.portfolio.listTokens(56);
    s.portfolio.addDefaultTokens(new Map([[56, [{ address: t, symbol: 'OTHER', name: 'Other', decimals: 6 }]]]));
    expect(s.portfolio.listTokens(56)).toEqual(before);
  });

  it('reads the built-in tokens of an imported wallet without any contract typed in', async () => {
    const s = mainnet();
    const t = await chain.deploy('TestToken', ['T', 'TTT', 18]);
    s.portfolio.addDefaultTokens(new Map([[56, [{ address: t, symbol: 'TTT', name: 'T', decimals: 18 }]]]));
    const [w] = watch(s, 1) as [Address];
    await chain.mint(t, w, 5n);
    await s.portfolio.scan(56);
    expect(rows(s)[0]?.tokenCount).toBe(1);
  });

  it('the built-in contracts are written with the right checksum and not twice', () => {
    for (const [, list] of DEFAULT_TOKENS) {
      expect(list.map((t) => t.address)).toEqual([...new Set(list.map((t) => getAddress(t.address)))]);
    }
    expect([...DEFAULT_TOKENS.values()].flat()).toHaveLength(36);
  });

  it('refuses a single address that is no token', async () => {
    const s = mainnet();
    await expect(s.portfolio.addToken(56, 'abc')).rejects.toThrow('Invalid contract address');
    await expect(s.portfolio.addToken(56, newWallet().address)).rejects.toThrow('is not a smart contract');
  });

  it('adding a hidden contract again shows it', async () => {
    const s = mainnet();
    const t = await chain.deploy('TestToken', ['T', 'TTT', 18]);
    await s.portfolio.addToken(56, t);
    s.portfolio.setHidden(56, t, true);
    expect((await s.portfolio.addTokens(56, [t])).added).toMatchObject([{ address: t, hidden: false }]);
  });

  it('has a limit, because each token is one more balance to read for every wallet', async () => {
    const s = mainnet();
    const many = Array.from({ length: MAX_TOKENS + 1 }, () => newWallet().address);
    await expect(s.portfolio.addTokens(56, many)).rejects.toThrow(`The token list can hold at most ${MAX_TOKENS} contracts per network`);
  });

  it('forgets the balances of a contract that is removed', async () => {
    const s = mainnet();
    const [w] = watch(s, 1) as [Address];
    const t = await chain.deploy('TestToken', ['T', 'TTT', 18]);
    await chain.mint(t, w, 5n);
    await s.portfolio.addToken(56, t);
    await s.portfolio.scan(56);
    expect(rows(s)[0]?.tokenCount).toBe(1);
    s.portfolio.removeToken(56, t);
    expect(rows(s)[0]?.tokenCount).toBe(0);
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM balances WHERE token = ?').get(t)).toEqual({ n: 0 });
  });
});

describe('wallet list', () => {
  let s: Services;
  let wallets: [Address, Address, Address, Address, Address];
  let t: Address;
  let u: Address;
  beforeEach(async () => {
    // 1 BNB = $600 and 1 PRC = $1,000. The other token has no price.
    s = mainnet([chain.url], async (url) =>
      url.includes('llama')
        ? json({ coins: { 'coingecko:binancecoin': { price: 600, confidence: 1 }, [`bsc:${t}`]: { price: 1000, confidence: 1 } } })
        : json([]),
    );
    const [a, b, c, d] = watch(s, 4) as [Address, Address, Address, Address];
    t = await chain.deploy('TestToken', ['Priced', 'PRC', 18]);
    u = await chain.deploy('TestToken', ['Unpriced', 'UNP', 18]);
    await s.portfolio.addToken(56, t);
    await s.portfolio.addToken(56, u);
    // #1: 1 BNB. #2: 2 PRC. #3: 0.5 BNB, 1 PRC and 7 units of UNP. #4: nothing. #5: added later and not read.
    await chain.setBalance(a, BNB);
    await chain.mint(t, b, 2n * BNB);
    await chain.setBalance(c, BNB / 2n);
    await chain.mint(t, c, BNB);
    await chain.mint(u, c, 7n);
    await s.portfolio.scan(56);
    wallets = [a, b, c, d, ...(watch(s, 1) as [Address])];
    s.portfolio.setLabel(d, 'Cold Storage É4');
  });

  const list = (query: Partial<WalletPageQuery> = {}): number[] =>
    s.portfolio.listWallets(56, { ...ALL, sort: 'index', desc: false, ...query }).rows.map((r) => r.index);
  const holdings = (query: Partial<HoldingQuery> = {}): Paged<Holding> => s.portfolio.holdings(56, { ...ALL, ...query });

  it('sorts by balance, value and number of tokens; wallets that were not read count as less than 0', () => {
    expect(list()).toEqual([1, 2, 3, 4, 5]);
    expect(list({ desc: true })).toEqual([5, 4, 3, 2, 1]);
    expect(list({ sort: 'bnb', desc: true })).toEqual([1, 3, 2, 4, 5]);
    expect(list({ sort: 'bnb' })).toEqual([5, 2, 4, 3, 1]);
    expect(rows(s).map((r) => r.usdMicros)).toEqual(['600000000', '2000000000', '1300000000', '0', null]);
    expect(list({ sort: 'usd', desc: true })).toEqual([2, 3, 1, 4, 5]);
    expect(list({ sort: 'tokens', desc: true })).toEqual([3, 2, 1, 4, 5]);
  });

  it('searches, filters and pages', () => {
    expect(list({ search: ' storage é ' })).toEqual([4]);
    expect(list({ search: wallets[1].slice(5, 20).toUpperCase() })).toEqual([2]);
    expect(list({ search: '%' })).toEqual([]);
    expect(list({ holds: 'native' })).toEqual([1, 3]);
    expect(list({ holds: t })).toEqual([2, 3]);
    expect(list({ unread: true })).toEqual([5]);
    expect(s.portfolio.listWallets(56, { limit: 2, offset: 2, sort: 'index', desc: false })).toMatchObject({
      total: 5,
      rows: [{ index: 3 }, { index: 4 }],
    });
    expect(s.portfolio.findAddresses(56, { holds: t })).toEqual([wallets[1], wallets[2]]);
    expect(s.portfolio.countHolding(56, wallets)).toBe(3);
  });

  it('gives the balance of one asset for every wallet', () => {
    const balances = s.portfolio.assetWallets(56, t);
    expect(balances.map((w) => w.balance)).toEqual(['0', (2n * BNB).toString(), BNB.toString(), '0', '0']);
    expect(balances[3]).toMatchObject({ address: wallets[3], label: 'Cold Storage É4', hasKey: false, isMaster: false });
  });

  it('lists holdings by asset, by wallet, and those of hidden tokens', () => {
    expect(holdings({ asset: t }).rows).toMatchObject([
      { wallet: wallets[1], balance: (2n * BNB).toString(), usdMicros: '2000000000' },
      { wallet: wallets[2], balance: BNB.toString(), usdMicros: '1000000000' },
    ]);
    const all = holdings().rows.map((h) => [wallets.indexOf(h.wallet) + 1, h.asset]);
    expect(all).toEqual([[1, 'native'], [2, t], [3, 'native'], [3, t], [3, u]]);
    expect(holdings({ limit: 2, offset: 1 })).toMatchObject({ total: 5, rows: [{ asset: t }, { asset: 'native' }] });
    expect(holdings({ search: 'unpriced' })).toMatchObject({ total: 1, rows: [{ asset: u, usdMicros: null }] });
    expect(holdings({ search: 'bnb' }).total).toBe(2);
    expect(holdings({ asset: t, search: wallets[2] }).total).toBe(1);
    s.portfolio.setHidden(56, t, true);
    expect(holdings().total).toBe(3);
    expect(holdings({ hidden: true }).rows.map((h) => h.asset)).toEqual([t, t]);
  });
});

it('wallets, labels and balances are the same after a restart', async () => {
  const local = await TestChain.start();
  const rig = new Rig(local);
  open.push({ stop: () => local.stop() }, { stop: () => rig.dispose() });
  const [a, b, c, d, e] = newWallets(5) as [TestWallet, TestWallet, TestWallet, TestWallet, TestWallet];
  await rig.importWallets([a, b, c, d, e]);
  const token = await local.deploy('TestToken', ['T', 'TTT', 18]);
  await local.mint(token, c.address, 3n);
  await local.setBalance(b.address, 5n);
  await rig.services.portfolio.addToken(31337, token);
  await rig.services.portfolio.scan(31337);
  rig.services.portfolio.setLabel(e.address, 'last');
  rig.services.removeWallets([a.address]);
  const before = walletRows(rig.services);
  expect(before.map((r) => [r.index, r.address, r.bnb, r.tokenCount, r.label])).toEqual([
    [1, b.address, '5', 0, ''],
    [2, c.address, '0', 1, ''],
    [3, d.address, '0', 0, ''],
    [4, e.address, '0', 0, 'last'],
  ]);
  await rig.restart();
  expect(walletRows(rig.services)).toEqual(before.map((r) => ({ ...r, hasKey: false })));
  expect(rig.services.portfolio.unreadCount(31337)).toBe(0);
});

describe('token prices', () => {
  const cake = '0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82' as const;
  const scam = '0x1111111111111111111111111111111111111111' as const;

  it('ignores low-confidence prices and thin liquidity pools', async () => {
    const r = await fetchPrices([cake, scam], BSC_PRICES, async (url) =>
      url.includes('llama')
        ? json({ coins: { [`bsc:${scam}`]: { price: 1_000_000, confidence: 0.2 }, 'coingecko:binancecoin': { price: 450, confidence: 1 } } })
        : json([
            { baseToken: { address: cake }, priceUsd: '1.5', liquidity: { usd: 900_000 } },
            { baseToken: { address: cake }, priceUsd: '9.9', liquidity: { usd: 6_000 } },
            { baseToken: { address: scam }, priceUsd: '1000000', liquidity: { usd: 12 } },
          ]),
    );
    expect(r.native?.usd).toBe('450');
    expect(r.tokens.get(cake)).toEqual({ usd: '1.5', source: 'DexScreener' });
    expect(r.tokens.has(scam)).toBe(false);
  });

  it('a failing price service does not break the scan', async () => {
    const s = mainnet([chain.url], noNetwork);
    const [w] = watch(s, 1) as [Address];
    const t = await chain.deploy('TestToken', ['Own', 'OWN', 18]);
    await chain.mint(t, w, 3n);
    await s.portfolio.addToken(56, t);
    await s.portfolio.scan(56);
    expect(s.portfolio.scanState).toMatchObject({ error: null, phase: 'Done' });
    expect(s.portfolio.scanState.warnings).toEqual([
      'Could not get prices from DefiLlama (HTTP 503)',
      'Could not get prices from DexScreener (HTTP 503)',
    ]);
    expect(tokenIn(s, t)).toMatchObject({ total: '3', totalUsdMicros: null });
  });
});

describe('balances after a transaction', () => {
  it('are updated as soon as the batch ends', async () => {
    const local = await TestChain.start();
    const rig = new Rig(local);
    open.push({ stop: () => local.stop() }, { stop: () => rig.dispose() });
    const [w, dest] = newWallets(2) as [TestWallet, TestWallet];
    await rig.setupMaster();
    await rig.importWallets([w, dest]);
    const t = await local.deploy('TestToken', ['T', 'TTT', 18]);
    await local.mint(t, w.address, 50n);
    await rig.services.portfolio.addToken(31337, t);
    await rig.services.portfolio.scan(31337);
    await rig.execute((await rig.plan(t, [w], dest.address)).id);
    expect(rig.services.portfolio.holdings(31337, { ...ALL, asset: t }).rows).toMatchObject([{ wallet: dest.address, balance: '50' }]);
  });
});
