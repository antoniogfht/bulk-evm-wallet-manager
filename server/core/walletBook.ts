/**
 * The wallet list and the balances read last, kept in memory and written through to the database.
 *
 * With tens of thousands of wallets, totals, searching and sorting have to be quick: the app asks for them every
 * second while a scan runs, and reading the whole table each time would block everything else.
 */

import type { Address, Asset, ChainId } from '../../shared/types.ts';
import type { BalancePart } from './chain.ts';
import { transaction } from './db.ts';
import type { Db } from './db.ts';

export const NATIVE = 'native';

export interface Wallet {
  readonly address: Address;
  label: string;
  /** Position in the list, starting with 1. */
  index: number;
}

export interface Balance {
  amount: bigint;
  updatedAt: number;
}

export interface ScanRecord {
  /** When a balance of this wallet was read last. null = never. */
  updatedAt: number | null;
  /** Version of the token list that was read completely, see `PortfolioService`. */
  version: number;
  error: string | null;
}

export interface AssetTotal {
  amount: bigint;
  /** Wallets with more than 0. */
  holders: number;
}

interface NetworkBook {
  /** Tokens: only balances above 0. The coin: also 0, to tell an empty wallet from one that was not read yet. */
  balances: Map<Asset, Map<Address, Balance>>;
  scans: Map<Address, ScanRecord>;
  totals: Map<Asset, AssetTotal>;
}

function statements(db: Db) {
  return {
    lastPosition: db.prepare('SELECT COALESCE(MAX(position), 0) AS p FROM wallets'),
    addWallet: db.prepare('INSERT INTO wallets (address, label, position, created_at) VALUES (?, ?, ?, ?)'),
    label: db.prepare('UPDATE wallets SET label = ? WHERE address = ?'),
    dropWallet: db.prepare('DELETE FROM wallets WHERE address = ?'),
    addAddress: db.prepare('INSERT INTO addresses (address) VALUES (?)'),
    dropAddress: db.prepare('DELETE FROM addresses WHERE address = ?'),
    dropLostBalances: db.prepare('DELETE FROM balances WHERE address_id NOT IN (SELECT id FROM addresses)'),
    dropLostScans: db.prepare('DELETE FROM wallet_scan WHERE address_id NOT IN (SELECT id FROM addresses)'),
    putBalance: db.prepare('INSERT OR REPLACE INTO balances (chain_id, token, address_id, amount, updated_at) VALUES (?, ?, ?, ?, ?)'),
    dropBalance: db.prepare('DELETE FROM balances WHERE chain_id = ? AND token = ? AND address_id = ?'),
    dropAsset: db.prepare('DELETE FROM balances WHERE chain_id = ? AND token = ?'),
    putScan: db.prepare('INSERT OR REPLACE INTO wallet_scan (chain_id, address_id, updated_at, version, error) VALUES (?, ?, ?, ?, ?)'),
    balances: db.prepare('SELECT address_id, token, amount, updated_at FROM balances WHERE chain_id = ?'),
    scans: db.prepare('SELECT address_id, updated_at, version, error FROM wallet_scan WHERE chain_id = ?'),
  };
}

export class WalletBook {
  readonly #db: Db;
  readonly #sql: ReturnType<typeof statements>;
  readonly #wallets = new Map<Address, Wallet>();
  /** The number under which the balances of an address are saved. */
  readonly #ids = new Map<Address, number>();
  readonly #networks = new Map<ChainId, NetworkBook>();
  #revision = 0;

  constructor(db: Db) {
    this.#db = db;
    this.#sql = statements(db);
    const rows = db.prepare('SELECT address, label FROM wallets ORDER BY position').iterate() as Iterable<{ address: Address; label: string }>;
    for (const { address, label } of rows) this.#wallets.set(address, { address, label, index: this.#wallets.size + 1 });
    const ids = db.prepare('SELECT id, address FROM addresses ORDER BY id').iterate() as Iterable<{ id: number; address: Address }>;
    // The same string as in the list, not a second copy of it.
    for (const { id, address } of ids) this.#ids.set(this.#wallets.get(address)?.address ?? address, id);
  }

  /** Changes with every write. Whatever was worked out from the book can be used again while this stays the same. */
  get revision(): number {
    return this.#revision;
  }

  // ---------- Wallet list ----------

  get size(): number {
    return this.#wallets.size;
  }

  /** In the order of the list. */
  wallets(): IterableIterator<Wallet> {
    return this.#wallets.values();
  }

  addresses(): Address[] {
    return [...this.#wallets.keys()];
  }

  wallet(address: Address): Wallet | undefined {
    return this.#wallets.get(address);
  }

  add(entries: { address: Address; label: string }[]): void {
    let { p: position } = this.#sql.lastPosition.get() as { p: number };
    const now = Date.now();
    const ids = new Map<Address, number>();
    transaction(this.#db, () => {
      for (const { address, label } of entries) {
        this.#sql.addWallet.run(address, label, ++position, now);
        if (!this.#ids.has(address)) ids.set(address, this.#newId(address));
      }
    });
    for (const [address, id] of ids) this.#ids.set(address, id);
    for (const { address, label } of entries) this.#wallets.set(address, { address, label, index: this.#wallets.size + 1 });
    this.#listChanged();
  }

  remove(addresses: Address[]): void {
    transaction(this.#db, () => {
      for (const a of addresses) {
        this.#sql.dropWallet.run(a);
        this.#sql.dropAddress.run(a);
      }
      // One pass through each table for all wallets together.
      this.#sql.dropLostBalances.run();
      this.#sql.dropLostScans.run();
    });
    for (const a of addresses) {
      this.#wallets.delete(a);
      this.#ids.delete(a);
      for (const book of this.#networks.values()) {
        book.scans.delete(a);
        for (const held of book.balances.values()) held.delete(a);
      }
    }
    let index = 0;
    for (const w of this.#wallets.values()) w.index = ++index;
    this.#listChanged();
  }

  /** Returns false when the wallet is not in the list. */
  setLabel(address: Address, label: string): boolean {
    const wallet = this.#wallets.get(address);
    if (!wallet) return false;
    this.#sql.label.run(label, address);
    wallet.label = label;
    this.#revision++;
    return true;
  }

  // ---------- Balances ----------

  balance(chainId: ChainId, wallet: Address, asset: Asset): Balance | undefined {
    return this.#network(chainId).balances.get(asset)?.get(wallet);
  }

  scan(chainId: ChainId, wallet: Address): ScanRecord | undefined {
    return this.#network(chainId).scans.get(wallet);
  }

  /** Wallets of the list that hold some of an asset, in the order they were read. */
  *holders(chainId: ChainId, asset: Asset): Generator<[Wallet, Balance]> {
    for (const [address, balance] of this.#network(chainId).balances.get(asset) ?? []) {
      const wallet = this.#wallets.get(address);
      if (wallet && balance.amount > 0n) yield [wallet, balance];
    }
  }

  total(chainId: ChainId, asset: Asset): AssetTotal {
    const { totals } = this.#network(chainId);
    let total = totals.get(asset);
    if (!total) {
      total = { amount: 0n, holders: 0 };
      for (const [, { amount }] of this.holders(chainId, asset)) {
        total.amount += amount;
        total.holders++;
      }
      totals.set(asset, total);
    }
    return total;
  }

  /**
   * Saves what was read for some wallets. `version` is null when only some of the assets were asked for: this cannot
   * turn an unread wallet into a read one.
   */
  save(chainId: ChainId, assets: Asset[], { wallets, values }: BalancePart, version: number | null): void {
    const book = this.#network(chainId);
    const now = Date.now();
    // Only the Master Gas Wallet can be new here: every wallet of the list got its number when it was added.
    for (const w of wallets) if (!this.#ids.has(w)) this.#ids.set(w, this.#newId(w));
    transaction(this.#db, () => {
      wallets.forEach((wallet, w) => {
        let failed = 0;
        assets.forEach((asset, a) => {
          const amount = values[w * assets.length + a] ?? null;
          // When a read fails, the old balance stays and the error is reported. It is never overwritten with 0.
          if (amount === null) failed++;
          else this.#put(chainId, book, wallet, asset, amount, now);
        });
        const before = book.scans.get(wallet);
        if (version !== null) {
          this.#putScan(chainId, book, wallet, {
            updatedAt: failed < assets.length ? now : (before?.updatedAt ?? null),
            version,
            error: failed > 0 ? `Tokens that could not be read: ${failed} (keeping the old balances)` : null,
          });
        } else if (before && before.updatedAt !== null && failed < assets.length) {
          this.#putScan(chainId, book, wallet, { ...before, updatedAt: now });
        }
      });
    });
    book.totals.clear();
    this.#revision++;
  }

  /** Notes why these wallets could not be read. Their old balances stay. */
  fail(chainId: ChainId, wallets: Iterable<Address>, error: string): void {
    const book = this.#network(chainId);
    transaction(this.#db, () => {
      for (const wallet of wallets) {
        if (!this.#ids.has(wallet)) continue;
        const { updatedAt = null, version = 0 } = book.scans.get(wallet) ?? {};
        this.#putScan(chainId, book, wallet, { updatedAt, version, error });
      }
    });
    this.#revision++;
  }

  removeAsset(chainId: ChainId, asset: Asset): void {
    this.#sql.dropAsset.run(chainId, asset);
    const book = this.#network(chainId);
    book.balances.delete(asset);
    book.totals.delete(asset);
    this.#revision++;
  }

  #put(chainId: ChainId, book: NetworkBook, wallet: Address, asset: Asset, amount: bigint, now: number): void {
    let held = book.balances.get(asset);
    if (!held) book.balances.set(asset, (held = new Map<Address, Balance>()));
    const known = held.get(wallet);
    if (amount === 0n && (known ? known.amount === 0n : asset !== NATIVE)) {
      // Most wallets of a long list may be empty: a new time alone is not worth a write to the disk.
      if (known) known.updatedAt = now;
      return;
    }
    if (amount === 0n && asset !== NATIVE) {
      held.delete(wallet);
      this.#sql.dropBalance.run(chainId, asset, this.#id(wallet));
      return;
    }
    held.set(wallet, { amount, updatedAt: now });
    this.#sql.putBalance.run(chainId, asset, this.#id(wallet), amount.toString(), now);
  }

  #putScan(chainId: ChainId, book: NetworkBook, wallet: Address, record: ScanRecord): void {
    book.scans.set(wallet, record);
    this.#sql.putScan.run(chainId, this.#id(wallet), record.updatedAt, record.version, record.error);
  }

  #newId(address: Address): number {
    return Number(this.#sql.addAddress.run(address).lastInsertRowid);
  }

  /** `save` and `fail` make sure that it exists. */
  #id(address: Address): number {
    return this.#ids.get(address) as number;
  }

  /** The balances of a network are read from the database when they are needed for the first time. */
  #network(chainId: ChainId): NetworkBook {
    const loaded = this.#networks.get(chainId);
    if (loaded) return loaded;
    const book: NetworkBook = { balances: new Map(), scans: new Map(), totals: new Map() };
    const addresses = new Map(Array.from(this.#ids, ([address, id]) => [id, address]));
    const balances = this.#sql.balances.iterate(chainId) as Iterable<{ address_id: number; token: Asset; amount: string; updated_at: number }>;
    for (const r of balances) {
      const wallet = addresses.get(r.address_id);
      if (!wallet) continue;
      let held = book.balances.get(r.token);
      if (!held) book.balances.set(r.token, (held = new Map<Address, Balance>()));
      held.set(wallet, { amount: BigInt(r.amount), updatedAt: r.updated_at });
    }
    const scans = this.#sql.scans.iterate(chainId) as Iterable<{ address_id: number; updated_at: number | null; version: number; error: string | null }>;
    for (const r of scans) {
      const wallet = addresses.get(r.address_id);
      if (wallet) book.scans.set(wallet, { updatedAt: r.updated_at, version: r.version, error: r.error });
    }
    this.#networks.set(chainId, book);
    return book;
  }

  /** Totals count only the wallets in the list. */
  #listChanged(): void {
    for (const book of this.#networks.values()) book.totals.clear();
    this.#revision++;
  }
}
