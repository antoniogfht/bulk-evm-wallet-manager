/**
 * The token list, balance scans and the combined portfolio of all wallets.
 *
 * A scan reads the network's own coin and the token contracts the user typed in, and nothing else. This is what keeps
 * it quick with tens of thousands of wallets.
 */

import { getAddress, isAddress } from 'viem';
import type {
  AddTokensResult,
  Address,
  Asset,
  AssetWallet,
  ChainId,
  Holding,
  HoldingQuery,
  Paged,
  Portfolio,
  PortfolioToken,
  ScanState,
  TokenInfo,
  WalletPageQuery,
  WalletQuery,
  WalletRow,
  WalletSort,
} from '../../shared/types.ts';
import type { BalancePart, ChainClient, TokenMetadata } from './chain.ts';
import { transaction } from './db.ts';
import type { Db } from './db.ts';
import { DEFAULT_TOKENS } from './defaultTokens.ts';
import { AppError, errorMessage } from './errors.ts';
import { log } from './logger.ts';
import { isCoinAsToken } from './networks.ts';
import type { NetworkDef } from './networks.ts';
import { fetchPrices } from './prices.ts';
import type { FetchLike } from './prices.ts';
import { mapLimit } from './sync.ts';
import { usdMicros, usdValue } from './units.ts';
import { NATIVE, WalletBook } from './walletBook.ts';
import type { Balance, Wallet } from './walletBook.ts';

const PRICE_TTL_MS = 5 * 60_000;
/** Every token is one more read per wallet, so a long list makes each scan slow. */
export const MAX_TOKENS = 200;

const NO_SCAN: ScanState = {
  chainId: null,
  running: false,
  phase: '',
  done: 0,
  total: 0,
  startedAt: null,
  finishedAt: null,
  error: null,
  warnings: [],
};

interface TokenDbRow {
  chain_id: ChainId;
  address: Address;
  name: string;
  symbol: string;
  decimals: number;
  hidden: number;
  price_usd: string | null;
  price_source: string | null;
  price_updated_at: number | null;
}

export interface PortfolioDeps {
  db: Db;
  chain: (chainId: ChainId) => ChainClient;
  network: (chainId: ChainId) => NetworkDef;
  hasKey: (address: Address) => boolean;
  masterAddress: () => Address | null;
  fetchFn?: FetchLike;
}

/** Which wallets a scan reads. Default: all of them, and the Master Gas Wallet. */
export interface ScanTarget {
  wallets?: Address[];
  /** Only wallets that were not read completely with the current token list. */
  unread?: boolean;
}

/** What is needed to show a balance of the coin or a token. */
export interface AssetInfo {
  asset: Asset;
  symbol: string;
  name: string;
  decimals: number;
  /** USD value of an amount. null = no price. */
  worth: ((amount: bigint) => bigint) | null;
}

/** A name with a link or a reward offer is almost always an airdropped scam token. */
export function looksSuspicious(name: string, symbol: string): boolean {
  const text = `${name} ${symbol}`;
  return (
    /https?:|www\.|t\.me|\b[a-z0-9-]+\.(com|org|net|io|xyz|app|site|top|club|info|vip|cc|live|gift|events?)\b/i.test(text) ||
    /\b(claim|airdrop|reward|voucher|visit|bonus|free|giveaway|swap at)\b/i.test(text)
  );
}

export class PortfolioService {
  readonly #d: PortfolioDeps;
  readonly #book: WalletBook;
  readonly #fetch: FetchLike;
  readonly #abort = new AbortController();
  /** Networks where wallets or tokens were added while a scan was running. They are read right after it. */
  readonly #waiting = new Set<ChainId>();
  /** Changes when the token list or a price changes. */
  #revision = 0;
  readonly #cache = new Map<string, { stamp: string; value: unknown }>();
  #stopper = new AbortController();
  #current: Promise<void> = Promise.resolve();
  #scan: ScanState = NO_SCAN;

  constructor(deps: PortfolioDeps) {
    this.#d = deps;
    this.#book = new WalletBook(deps.db);
    const base = deps.fetchFn ?? ((url: string, init?: RequestInit) => fetch(url, init));
    this.#fetch = (url, init = {}) =>
      base(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.any([this.#abort.signal, this.#stopper.signal, ...(init.signal ? [init.signal] : [])]),
      });
  }

  /** Stops the running scan when the app closes and waits until it releases the database. */
  async stop(): Promise<void> {
    this.#waiting.clear();
    this.#abort.abort();
    await this.#current;
  }

  get scanState(): ScanState {
    return this.#scan;
  }

  /** The result of an old scan says nothing about another network. */
  scanStateOf(chainId: ChainId): ScanState {
    return this.#scan.running || this.#scan.chainId === chainId ? this.#scan : NO_SCAN;
  }

  /** Keeps the last result of each kind for as long as no wallet, balance, token or price changes. */
  #cached<T>(kind: string, key: unknown[], work: () => T): T {
    const stamp = JSON.stringify([this.#book.revision, this.#revision, ...key]);
    const last = this.#cache.get(kind);
    if (last?.stamp === stamp) return last.value as T;
    const value = work();
    this.#cache.set(kind, { stamp, value });
    return value;
  }

  // ---------- Wallets ----------

  get walletCount(): number {
    return this.#book.size;
  }

  walletAddresses(): Address[] {
    return this.#book.addresses();
  }

  keylessCount(): number {
    let count = 0;
    for (const { address } of this.#book.wallets()) if (!this.#d.hasKey(address)) count++;
    return count;
  }

  hasWallet(address: Address): boolean {
    return this.#book.wallet(address) !== undefined;
  }

  label(address: Address): string {
    return this.#book.wallet(address)?.label ?? '';
  }

  addWallets(entries: { address: Address; label: string }[]): void {
    this.#book.add(entries);
  }

  removeWallets(addresses: Address[]): void {
    this.#book.remove(addresses);
  }

  setLabel(address: Address, label: string): void {
    if (!this.#book.setLabel(address, label)) throw new AppError('NOT_FOUND', 'Wallet not found', 404);
  }

  /** One page of the wallet list. */
  listWallets(chainId: ChainId, query: WalletPageQuery): Paged<WalletRow> {
    const found = this.#find(chainId, query, query.sort, query.desc);
    const [coin, ...tokens] = this.assets(chainId);
    const master = this.#d.masterAddress();
    const rows = found.slice(query.offset, query.offset + query.limit).map((w): WalletRow => {
      const native = this.#book.balance(chainId, w.address, NATIVE);
      let usd = native ? (coin?.worth?.(native.amount) ?? null) : null;
      let tokenCount = 0;
      for (const token of tokens) {
        const held = this.#book.balance(chainId, w.address, token.asset);
        if (!held) continue;
        tokenCount++;
        if (token.worth) usd = (usd ?? 0n) + token.worth(held.amount);
      }
      const scan = this.#book.scan(chainId, w.address);
      return {
        index: w.index,
        address: w.address,
        label: w.label,
        hasKey: this.#d.hasKey(w.address),
        isMaster: w.address === master,
        bnb: native?.amount.toString() ?? null,
        usdMicros: usd?.toString() ?? null,
        tokenCount,
        updatedAt: scan?.updatedAt ?? null,
        scanError: scan?.error ?? null,
      };
    });
    return { rows, total: found.length };
  }

  /** The address of every wallet that matches, to select or copy all of them. */
  findAddresses(chainId: ChainId, query: WalletQuery): Address[] {
    return this.#find(chainId, query, 'index', false).map((w) => w.address);
  }

  #find(chainId: ChainId, { search = '', holds, unread = false }: WalletQuery, sort: WalletSort, desc: boolean): Wallet[] {
    const q = search.trim().toLowerCase();
    return this.#cached('wallets', [chainId, q, holds, unread, sort, desc], () => {
      const version = this.#version(chainId);
      const found: Wallet[] = [];
      for (const w of this.#book.wallets()) {
        if (q && !w.address.toLowerCase().includes(q) && !w.label.toLowerCase().includes(q)) continue;
        if (holds && (this.#book.balance(chainId, w.address, holds)?.amount ?? 0n) === 0n) continue;
        if (unread && !this.#isUnread(chainId, w.address, version)) continue;
        found.push(w);
      }
      if (sort === 'index') return desc ? found.reverse() : found;
      const values = this.#ranking(chainId, sort);
      const direction = desc ? -1 : 1;
      // Unknown values count as less than 0. Equal ones stay in the order of the list.
      return found
        .map((w) => ({ w, n: values.get(w.address) ?? -1n }))
        .sort((a, b) => (a.n === b.n ? 0 : a.n < b.n ? -direction : direction))
        .map(({ w }) => w);
    });
  }

  #ranking(chainId: ChainId, sort: Exclude<WalletSort, 'index'>): Map<Address, bigint> {
    const values = new Map<Address, bigint>();
    const add = (address: Address, n: bigint): void => {
      values.set(address, (values.get(address) ?? 0n) + n);
    };
    for (const { asset, worth } of this.assets(chainId)) {
      const isCoin = asset === NATIVE;
      if (sort === 'tokens' ? isCoin : sort === 'bnb' ? !isCoin : !worth) continue;
      if (isCoin) {
        // A wallet with 0 of the coin comes before one that was not read yet.
        for (const { address } of this.#book.wallets()) if (this.#book.balance(chainId, address, NATIVE)) add(address, 0n);
      }
      for (const [{ address }, { amount }] of this.#book.holders(chainId, asset)) {
        add(address, sort === 'tokens' ? 1n : sort === 'bnb' ? amount : (worth?.(amount) ?? 0n));
      }
    }
    return values;
  }

  /** Every wallet with its balance of one asset, for the lists where source wallets are picked. */
  assetWallets(chainId: ChainId, asset: Asset): AssetWallet[] {
    const master = this.#d.masterAddress();
    return Array.from(this.#book.wallets(), ({ address, label }) => ({
      address,
      label,
      balance: (this.#book.balance(chainId, address, asset)?.amount ?? 0n).toString(),
      hasKey: this.#d.hasKey(address),
      isMaster: address === master,
    }));
  }

  /** How many of these wallets hold some of the coin or of a visible token. */
  countHolding(chainId: ChainId, wallets: Address[]): number {
    const assets = this.assets(chainId).map((a) => a.asset);
    return wallets.filter((w) => assets.some((a) => (this.#book.balance(chainId, w, a)?.amount ?? 0n) > 0n)).length;
  }

  // ---------- Token list ----------

  listTokens(chainId: ChainId): TokenInfo[] {
    const rows = this.#d.db
      .prepare('SELECT * FROM tokens WHERE chain_id = ? ORDER BY created_at, address')
      .all(chainId) as unknown as TokenDbRow[];
    return rows.map(toTokenInfo);
  }

  getToken(chainId: ChainId, address: Address): TokenInfo | null {
    const row = this.#d.db.prepare('SELECT * FROM tokens WHERE chain_id = ? AND address = ?').get(chainId, address) as
      | TokenDbRow
      | undefined;
    return row ? toTokenInfo(row) : null;
  }

  /**
   * Puts the built-in tokens on the list. Each one is offered only once, so a token that the user removed or hid stays
   * that way, and a token that a later version brings is still added.
   */
  addDefaultTokens(tokens: ReadonlyMap<ChainId, TokenMetadata[]> = DEFAULT_TOKENS): void {
    const { db } = this.#d;
    const id = (chainId: ChainId, address: Address): string => `${chainId}:${address}`;
    const offered = new Set(JSON.parse(this.#setting('defaultTokens') ?? '[]') as string[]);
    for (const [chainId, list] of tokens) {
      const fresh = list.filter((t) => !offered.has(id(chainId, t.address)));
      const missing = fresh.filter((t) => !this.getToken(chainId, t.address));
      if (missing.length > 0) this.#saveTokens(chainId, missing);
      for (const t of fresh) offered.add(id(chainId, t.address));
    }
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('defaultTokens', JSON.stringify([...offered]));
  }

  /** Adds one contract, or throws why this is not possible. */
  async addToken(chainId: ChainId, raw: string): Promise<TokenInfo> {
    const { added, known, errors } = await this.addTokens(chainId, [raw]);
    const token = added[0] ?? known[0];
    if (!token) throw new AppError('NOT_TOKEN', errors[0]?.message ?? 'Invalid contract address');
    return token;
  }

  /** Adds contracts to the token list. Name, symbol and decimals are always read on-chain, typed data is not trusted. */
  async addTokens(chainId: ChainId, input: string[]): Promise<AddTokensResult> {
    const { nativeSymbol: coin } = this.#d.network(chainId);
    const errors: AddTokensResult['errors'] = [];
    const known: TokenInfo[] = [];
    /** Contract -> line it was typed in. */
    const wanted = new Map<Address, number>();
    input.forEach((raw, i) => {
      const line = i + 1;
      if (!isAddress(raw, { strict: false })) {
        errors.push({ line, message: 'Invalid contract address' });
        return;
      }
      const address = getAddress(raw);
      if (isCoinAsToken(chainId, address)) {
        errors.push({ line, message: `This contract is ${coin} itself in the form of a token. Transfer ${coin} instead` });
        return;
      }
      const token = this.getToken(chainId, address);
      if (token && !token.hidden) known.push(token);
      else if (!wanted.has(address)) wanted.set(address, line);
    });
    if (this.listTokens(chainId).length + wanted.size > MAX_TOKENS) {
      throw new AppError('TOO_MANY', `The token list can hold at most ${MAX_TOKENS} contracts per network`);
    }

    const chain = this.#d.chain(chainId);
    const candidates = [...wanted];
    const metas = candidates.length > 0 ? await chain.tokenMetadata([...wanted.keys()]) : [];
    const valid = metas.filter((m) => m !== null);
    if (valid.length > 0) this.#saveTokens(chainId, valid);
    await mapLimit(candidates, 5, async ([address, line], i) => {
      if (metas[i]) return;
      const message = await chain
        .hasCode(address)
        .then(
          (has) =>
            has
              ? 'This contract does not answer like a token (decimals and balances)'
              : 'This address is not a smart contract on the selected network',
          errorMessage,
        );
      errors.push({ line, message });
    });
    return {
      added: valid.flatMap((m) => this.getToken(chainId, m.address) ?? []),
      known,
      errors: errors.sort((a, b) => a.line - b.line),
    };
  }

  /** A hidden token is not read. When it is shown again its balance may be old, so every wallet has to be read again. */
  setHidden(chainId: ChainId, address: Address, hidden: boolean): void {
    const token = this.getToken(chainId, address);
    if (!token || token.hidden === hidden) return;
    const { db } = this.#d;
    transaction(db, () => {
      const version = hidden ? 0 : this.#nextVersion(chainId);
      db.prepare('UPDATE tokens SET hidden = ?, version = ? WHERE chain_id = ? AND address = ?').run(hidden ? 1 : 0, version, chainId, address);
    });
    this.#revision++;
  }

  removeToken(chainId: ChainId, address: Address): void {
    transaction(this.#d.db, () => {
      this.#d.db.prepare('DELETE FROM tokens WHERE chain_id = ? AND address = ?').run(chainId, address);
      this.#book.removeAsset(chainId, address);
    });
    this.#revision++;
  }

  #saveTokens(chainId: ChainId, metas: TokenMetadata[]): void {
    const { db } = this.#d;
    const insert = db.prepare(
      `INSERT INTO tokens (chain_id, address, name, symbol, decimals, version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (chain_id, address) DO UPDATE SET
         name = excluded.name, symbol = excluded.symbol, decimals = excluded.decimals, version = excluded.version, hidden = 0`,
    );
    transaction(db, () => {
      const version = this.#nextVersion(chainId);
      const now = Date.now();
      // The times differ, so contracts added together stay in the order in which they were typed.
      metas.forEach((m, i) => insert.run(chainId, m.address, m.name, m.symbol, m.decimals, version, now + i));
    });
    this.#revision++;
  }

  /**
   * The version of the token list. A token carries the version in which it became visible, and a wallet the version
   * it was read with. So wallets that still miss a new token are known, even when the app was closed halfway.
   */
  #version(chainId: ChainId): number {
    return this.#cached('version', [chainId], () => {
      const row = this.#d.db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM tokens WHERE chain_id = ? AND hidden = 0').get(chainId);
      return (row as { v: number }).v;
    });
  }

  /** Counts on even when the newest token is removed, so a version never stands for two different lists. */
  #nextVersion(chainId: ChainId): number {
    const key = `tokens:${chainId}`;
    const next = Number(this.#setting(key) ?? 0) + 1;
    this.#d.db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, String(next));
    return next;
  }

  #setting(key: string): string | null {
    const row = this.#d.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  /** Coins of test networks have no real value, so they get no price. */
  nativePrice(chainId: ChainId): string | null {
    return this.#setting(`price:${chainId}`);
  }

  /** The coin first, then the visible tokens; or only the hidden ones. */
  assets(chainId: ChainId, hidden = false): AssetInfo[] {
    const info = (asset: Asset, symbol: string, name: string, decimals: number, price: string | null): AssetInfo => ({
      asset,
      symbol,
      name,
      decimals,
      worth: price ? usdValue(decimals, price) : null,
    });
    const tokens = this.listTokens(chainId)
      .filter((t) => t.hidden === hidden)
      .map((t) => info(t.address, t.symbol, t.name, t.decimals, t.priceUsd));
    if (hidden) return tokens;
    const { nativeSymbol } = this.#d.network(chainId);
    return [info(NATIVE, nativeSymbol, nativeSymbol, 18, this.nativePrice(chainId)), ...tokens];
  }

  // ---------- Portfolio ----------

  portfolio(chainId: ChainId): Portfolio {
    return this.#cached('portfolio', [chainId], () => {
      const nativePriceUsd = this.nativePrice(chainId);
      const native = this.#book.total(chainId, NATIVE);
      const tokens = this.listTokens(chainId).map((t): PortfolioToken => {
        const { amount, holders } = this.#book.total(chainId, t.address);
        return {
          ...t,
          total: amount.toString(),
          totalUsdMicros: t.priceUsd ? usdMicros(amount, t.decimals, t.priceUsd).toString() : null,
          holderCount: holders,
        };
      });
      tokens.sort((a, b) => {
        const av = BigInt(a.totalUsdMicros ?? '-1');
        const bv = BigInt(b.totalUsdMicros ?? '-1');
        if (av !== bv) return av > bv ? -1 : 1;
        return b.holderCount - a.holderCount || a.symbol.localeCompare(b.symbol);
      });
      return {
        chainId,
        nativePriceUsd,
        nativeTotal: native.amount.toString(),
        nativeUsdMicros: nativePriceUsd ? usdMicros(native.amount, 18, nativePriceUsd).toString() : null,
        nativeHolderCount: native.holders,
        tokens,
      };
    });
  }

  /** The wallets that hold one asset, largest balance first; or everything that is held, wallet by wallet. */
  holdings(chainId: ChainId, { asset, hidden = false, search = '', limit, offset }: HoldingQuery): Paged<Holding> {
    const q = search.trim().toLowerCase();
    const has = (s: string): boolean => s.toLowerCase().includes(q);
    const rows: Holding[] = [];
    let total = 0;
    for (const { wallet, info, balance } of asset ? this.#holdersOf(chainId, asset) : this.#everything(chainId, hidden)) {
      if (q && !has(wallet.address) && !has(wallet.label) && (asset || (!has(info.symbol) && !has(info.name) && !has(info.asset)))) continue;
      if (total >= offset && total < offset + limit) {
        rows.push({
          wallet: wallet.address,
          label: wallet.label,
          asset: info.asset,
          balance: balance.amount.toString(),
          usdMicros: info.worth?.(balance.amount).toString() ?? null,
          updatedAt: balance.updatedAt,
        });
      }
      total++;
    }
    return { rows, total };
  }

  #holdersOf(chainId: ChainId, asset: Asset): { wallet: Wallet; info: AssetInfo; balance: Balance }[] {
    return this.#cached('holders', [chainId, asset], () => {
      const info = [...this.assets(chainId), ...this.assets(chainId, true)].find((a) => a.asset === asset);
      if (!info) return [];
      return Array.from(this.#book.holders(chainId, asset), ([wallet, balance]) => ({ wallet, info, balance })).sort((a, b) =>
        a.balance.amount === b.balance.amount ? a.wallet.index - b.wallet.index : a.balance.amount > b.balance.amount ? -1 : 1,
      );
    });
  }

  *#everything(chainId: ChainId, hidden: boolean): Generator<{ wallet: Wallet; info: AssetInfo; balance: Balance }> {
    const assets = this.assets(chainId, hidden);
    for (const wallet of this.#book.wallets()) {
      for (const info of assets) {
        const balance = this.#book.balance(chainId, wallet.address, info.asset);
        if (balance && balance.amount > 0n) yield { wallet, info, balance };
      }
    }
  }

  cachedBalance(chainId: ChainId, wallet: Address): { amount: string; updatedAt: number } | null {
    const known = this.#book.balance(chainId, wallet, NATIVE);
    return known ? { amount: known.amount.toString(), updatedAt: known.updatedAt } : null;
  }

  // ---------- Scan ----------

  #isUnread(chainId: ChainId, wallet: Address, version: number): boolean {
    const scan = this.#book.scan(chainId, wallet);
    return !scan || scan.updatedAt === null || scan.error !== null || scan.version < version;
  }

  /** Wallets whose balances are missing or incomplete: never read, a failed read, or a token added since. */
  unreadCount(chainId: ChainId): number {
    return this.#cached('unread', [chainId], () => {
      const version = this.#version(chainId);
      let count = 0;
      for (const { address } of this.#book.wallets()) if (this.#isUnread(chainId, address, version)) count++;
      return count;
    });
  }

  /** Runs in the background. */
  startScan(chainId: ChainId, target: ScanTarget = {}): void {
    if (this.#scan.running) throw new AppError('SCAN_RUNNING', 'A balance scan is running, please wait', 409);
    void this.scan(chainId, target).catch((err: unknown) => log.warn(`Balance scan failed: ${errorMessage(err)}`));
  }

  /** Reads what is missing after wallets or tokens were added: now, or right after the scan that is running. */
  scanUnread(chainId: ChainId): void {
    if (this.#scan.running) this.#waiting.add(chainId);
    else if (this.unreadCount(chainId) > 0) this.startScan(chainId, { unread: true });
  }

  /** Stops at once. What was read so far is kept. */
  stopScan(): void {
    this.#waiting.clear();
    this.#stopper.abort();
  }

  #scanWaiting(): void {
    const [next] = this.#waiting;
    if (next === undefined || this.#scan.running || this.#abort.signal.aborted) return;
    this.#waiting.delete(next);
    this.scanUnread(next);
    this.#scanWaiting();
  }

  scan(chainId: ChainId, target: ScanTarget = {}): Promise<void> {
    if (this.#scan.running || this.#abort.signal.aborted) return Promise.resolve();
    const run = this.#runScan(chainId, target);
    this.#current = run.catch(() => undefined);
    return run.finally(() => this.#scanWaiting());
  }

  async #runScan(chainId: ChainId, target: ScanTarget): Promise<void> {
    const state: ScanState = { ...NO_SCAN, chainId, running: true, phase: 'Reading on-chain balances', startedAt: Date.now(), warnings: [] };
    this.#scan = state;
    this.#stopper = new AbortController();
    const stopped = this.#stopper.signal;
    const signal = AbortSignal.any([stopped, this.#abort.signal]);
    try {
      const wallets = this.#targets(chainId, target);
      state.total = wallets.length;
      await this.#readBalances(chainId, wallets, state, signal);
      if (!signal.aborted && state.error === null) await this.#refreshPrices(chainId, state, signal);
    } catch (err) {
      if (!signal.aborted) state.error = errorMessage(err);
    } finally {
      state.running = false;
      state.finishedAt = Date.now();
      state.phase = state.error ? 'Failed' : stopped.aborted ? 'Stopped' : 'Done';
    }
  }

  #targets(chainId: ChainId, { wallets, unread = false }: ScanTarget): Address[] {
    if (wallets) return [...new Set(wallets)];
    if (unread) return this.findAddresses(chainId, { unread: true });
    const master = this.#d.masterAddress();
    return [...this.walletAddresses(), ...(master && !this.hasWallet(master) ? [master] : [])];
  }

  async #readBalances(chainId: ChainId, wallets: Address[], state: ScanState, signal: AbortSignal): Promise<void> {
    const version = this.#version(chainId);
    const assets = this.assets(chainId);
    const keys = assets.map((a) => a.asset);
    const failed = assets.map(() => 0);
    const left = new Set(wallets);
    try {
      await this.#d.chain(chainId).scanBalances(
        wallets,
        keys.map((k) => (k === NATIVE ? null : k)),
        (part) => {
          this.#book.save(chainId, keys, this.#withoutRemoved(part), version);
          for (const w of part.wallets) left.delete(w);
          part.values.forEach((value, i) => {
            if (value === null) failed[i % keys.length] = (failed[i % keys.length] ?? 0) + 1;
          });
          state.done = wallets.length - left.size;
        },
        signal,
      );
    } catch (err) {
      // Closing the app halfway is not an error of the wallets.
      if (signal.aborted) return;
      const reason = errorMessage(err);
      this.#book.fail(chainId, left, reason);
      if (left.size === wallets.length) state.error = reason;
      else state.warnings.push(`Wallets that could not be read: ${left.size}/${wallets.length}. ${reason}`);
    }
    assets.forEach(({ symbol }, i) => {
      const n = failed[i] ?? 0;
      if (n > 0) state.warnings.push(`Wallets whose ${symbol} balance could not be read: ${n} (keeping the old balances)`);
    });
  }

  /** Wallets deleted while the answer was on its way must not come back. */
  #withoutRemoved(part: BalancePart): BalancePart {
    const master = this.#d.masterAddress();
    const stays = (w: Address): boolean => this.hasWallet(w) || w === master;
    if (part.wallets.every(stays)) return part;
    const perWallet = part.values.length / part.wallets.length;
    return {
      wallets: part.wallets.filter(stays),
      values: part.values.filter((_, i) => stays(part.wallets[Math.floor(i / perWallet)] as Address)),
    };
  }

  /** Quick update of the coin and one token for one wallet, used right after a transaction is confirmed. */
  async refreshPair(chainId: ChainId, wallet: Address, token: Address | null): Promise<void> {
    const values = await this.#d.chain(chainId).balances([{ wallet, token: null }, ...(token ? [{ wallet, token }] : [])]);
    this.#book.save(chainId, [NATIVE, ...(token ? [token] : [])], { wallets: [wallet], values }, null);
  }

  /** Asks for the prices of the coin and the tokens held. Only token contracts are sent, never a wallet address. */
  async #refreshPrices(chainId: ChainId, state: ScanState, signal: AbortSignal): Promise<void> {
    const { prices } = this.#d.network(chainId);
    if (!prices) return;
    const { db } = this.#d;
    const now = Date.now();
    const stale = this.listTokens(chainId).filter(
      (t) =>
        !t.hidden && this.#book.total(chainId, t.address).holders > 0 && (t.priceUpdatedAt === null || now - t.priceUpdatedAt > PRICE_TTL_MS),
    );
    state.phase = 'Updating prices';
    const result = await fetchPrices(stale.map((t) => t.address), prices, this.#fetch);
    if (signal.aborted) return;
    state.warnings.push(...result.warnings);
    const save = db.prepare(
      'UPDATE tokens SET price_usd = ?, price_source = ?, price_updated_at = ? WHERE chain_id = ? AND address = ?',
    );
    transaction(db, () => {
      if (result.native) {
        db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(`price:${chainId}`, result.native.usd);
      }
      for (const t of stale) {
        const quote = result.tokens.get(t.address);
        // No new price: delete the old one only if the API really answered, so a network error does not lose prices.
        if (quote) save.run(quote.usd, quote.source, now, chainId, t.address);
        else if (result.warnings.length === 0) save.run(null, null, now, chainId, t.address);
      }
    });
    this.#revision++;
  }
}

function toTokenInfo(r: TokenDbRow): TokenInfo {
  return {
    chainId: r.chain_id,
    address: r.address,
    name: r.name,
    symbol: r.symbol,
    decimals: r.decimals,
    hidden: r.hidden === 1,
    suspicious: looksSuspicious(r.name, r.symbol),
    priceUsd: r.price_usd,
    priceSource: r.price_source,
    priceUpdatedAt: r.price_updated_at,
  };
}
