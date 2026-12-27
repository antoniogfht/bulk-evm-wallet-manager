/** Reads and writes batches, the wallets in them and on-chain transactions in SQLite. */

import { randomUUID } from 'node:crypto';
import type { StatementSync } from 'node:sqlite';
import type { Hex } from 'viem';
import type {
  Address,
  ChainId,
  FundingSummary,
  Hash,
  ItemStatus,
  Job,
  JobItem,
  JobItemFilter,
  JobItemQuery,
  JobKind,
  JobStatus,
  Paged,
  StepState,
  TokenInfo,
  TransferMode,
  TxPurpose,
  TxRow,
  TxStatus,
} from '../../shared/types.ts';
import { transaction } from './db.ts';
import type { Db } from './db.ts';

type JobToken = Pick<TokenInfo, 'address' | 'symbol' | 'name' | 'decimals'>;

export interface JobRecord {
  id: string;
  chainId: ChainId;
  kind: JobKind;
  status: JobStatus;
  token: JobToken | null;
  destination: Address;
  mode: TransferMode;
  fixedAmount: bigint | null;
  minBalance: bigint | null;
  autoFund: boolean;
  autoSweep: boolean;
  concurrency: number;
  funding: FundingSummary | null;
  warnings: string[];
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

/** Fields of job_items that the engine may update. */
export interface ItemPatch {
  status?: ItemStatus;
  reason?: string | null;
  warning?: string | null;
  token_balance?: string | null;
  amount?: string | null;
  current_bnb?: string | null;
  required_bnb?: string | null;
  funding_bnb?: string | null;
  estimated_fee?: string | null;
  gas_limit?: string | null;
  fund_state?: StepState;
  transfer_state?: StepState;
  sweep_state?: StepState;
  fund_error?: string | null;
  transfer_error?: string | null;
  sweep_error?: string | null;
  sweep_note?: string | null;
  received_amount?: string | null;
  swept_bnb?: string | null;
  residual_bnb?: string | null;
}

export interface ItemRecord extends Required<ItemPatch> {
  id: number;
  job_id: string;
  position: number;
  wallet: Address;
}

export interface TxRecord {
  id: number;
  job_id: string | null;
  item_id: number | null;
  purpose: TxPurpose;
  chain_id: ChainId;
  from_addr: Address;
  to_addr: Address;
  token: Address | null;
  token_symbol: string | null;
  token_decimals: number | null;
  amount: string;
  value: string;
  nonce: number;
  gas_limit: string;
  gas_price: string;
  gas_used: string | null;
  fee: string | null;
  hash: Hash;
  raw: Hex | null;
  status: TxStatus;
  error: string | null;
  block_number: string | null;
  created_at: number;
  updated_at: number;
}

export type NewTx = Pick<
  TxRecord,
  | 'job_id'
  | 'item_id'
  | 'purpose'
  | 'chain_id'
  | 'from_addr'
  | 'to_addr'
  | 'token'
  | 'token_symbol'
  | 'token_decimals'
  | 'amount'
  | 'value'
  | 'nonce'
  | 'gas_limit'
  | 'gas_price'
  | 'hash'
> & { raw: Hex };

interface JobDbRow {
  id: string;
  chain_id: ChainId;
  kind: JobKind;
  status: JobStatus;
  token: Address | null;
  token_symbol: string | null;
  token_name: string | null;
  token_decimals: number | null;
  destination: Address;
  mode: TransferMode;
  fixed_amount: string | null;
  min_balance: string | null;
  auto_fund: number;
  auto_sweep: number;
  concurrency: number;
  funding: string | null;
  warnings: string;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}

/** Everything that is counted or added up over all wallets of a batch. */
type JobSums = Pick<Job, 'totals' | 'totalAmount' | 'movedAmount' | 'actualGasFee'>;

export interface TxFilter {
  chainId: ChainId;
  purpose?: TxPurpose | undefined;
  status?: TxStatus | undefined;
  search?: string | undefined;
  limit: number;
  offset: number;
}

const ITEM_DEFAULTS: Required<ItemPatch> = {
  status: 'ready',
  reason: null,
  warning: null,
  token_balance: null,
  amount: null,
  current_bnb: null,
  required_bnb: null,
  funding_bnb: null,
  estimated_fee: null,
  gas_limit: null,
  fund_state: 'pending',
  transfer_state: 'pending',
  sweep_state: 'pending',
  fund_error: null,
  transfer_error: null,
  sweep_error: null,
  sweep_note: null,
  received_amount: null,
  swept_bnb: null,
  residual_bnb: null,
};
const ITEM_COLUMNS = Object.keys(ITEM_DEFAULTS) as (keyof ItemPatch)[];

/** Must be written like the condition of the index, or SQLite does not use it. */
const OPEN_TXS = "txs INDEXED BY idx_txs_open WHERE status IN ('signed', 'pending')";

const ITEM_FILTERS: Record<JobItemFilter, string> = {
  all: 'TRUE',
  eligible: "i.status <> 'ineligible'",
  issues: "(i.status = 'ineligible' OR i.warning IS NOT NULL)",
  failed: "i.status IN ('failed', 'review', 'cancelled')",
  active: "i.status IN ('processing', 'pending')",
  done: "i.status IN ('completed', 'skipped')",
};

/** Names to show next to addresses and chain IDs. */
export interface JobStoreNames {
  explorer: (chainId: ChainId) => string | null;
  /** Symbol of the network's own coin. */
  coin: (chainId: ChainId) => string;
  label: (wallet: Address) => string;
}

export class JobStore {
  readonly db: Db;
  readonly #explorer: (chainId: ChainId) => string | null;
  readonly #coin: (chainId: ChainId) => string;
  readonly #label: (wallet: Address) => string;
  /** One statement for each set of columns that is updated together. */
  readonly #patches = new Map<string, StatementSync>();
  /** Adding up a batch of tens of thousands of wallets takes a while, so it is done again only after a change. */
  readonly #sums = new Map<string, JobSums>();
  readonly #jobOfItem: StatementSync;
  readonly #jobOfTx: StatementSync;

  constructor(db: Db, names: JobStoreNames) {
    this.db = db;
    this.#explorer = names.explorer;
    this.#coin = names.coin;
    this.#label = names.label;
    this.#jobOfItem = db.prepare('SELECT job_id FROM job_items WHERE id = ?');
    this.#jobOfTx = db.prepare('SELECT job_id FROM txs WHERE id = ?');
  }

  /** Writes many changes at once. One by one, each of them would wait for the disk. */
  together(fn: () => void): void {
    transaction(this.db, fn);
  }

  // ---------- Job ----------

  createJob(
    job: Omit<JobRecord, 'id' | 'status' | 'createdAt' | 'startedAt' | 'finishedAt'>,
    items: (ItemPatch & { wallet: Address })[],
  ): string {
    const id = randomUUID();
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO jobs (id, chain_id, kind, status, token, token_symbol, token_name, token_decimals, destination,
             mode, fixed_amount, min_balance, auto_fund, auto_sweep, concurrency, funding, warnings, created_at)
           VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          job.chainId,
          job.kind,
          job.token?.address ?? null,
          job.token?.symbol ?? null,
          job.token?.name ?? null,
          job.token?.decimals ?? null,
          job.destination,
          job.mode,
          job.fixedAmount?.toString() ?? null,
          job.minBalance?.toString() ?? null,
          job.autoFund ? 1 : 0,
          job.autoSweep ? 1 : 0,
          job.concurrency,
          job.funding ? JSON.stringify(job.funding) : null,
          JSON.stringify(job.warnings),
          Date.now(),
        );
      const insert = this.db.prepare(
        `INSERT INTO job_items (job_id, position, wallet, ${ITEM_COLUMNS.join(', ')}) VALUES (?, ?, ?${', ?'.repeat(ITEM_COLUMNS.length)})`,
      );
      items.forEach((item, i) => {
        const row = { ...ITEM_DEFAULTS, ...item };
        insert.run(id, i, item.wallet, ...ITEM_COLUMNS.map((c) => row[c]));
      });
    });
    return id;
  }

  job(id: string): JobRecord | null {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as JobDbRow | undefined;
    return row ? toJobRecord(row) : null;
  }

  setJobStatus(id: string, status: JobStatus): void {
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE jobs SET status = ?,
           started_at = CASE WHEN ? = 'running' THEN COALESCE(started_at, ?) ELSE started_at END,
           finished_at = CASE WHEN ? IN ('completed', 'partial', 'cancelled') THEN ? ELSE NULL END
         WHERE id = ?`,
      )
      .run(status, status, now, status, now, id);
  }

  deleteDraft(id: string): void {
    this.db.prepare("DELETE FROM jobs WHERE id = ? AND status = 'draft'").run(id);
    this.#sums.delete(id);
  }

  purgeOldDrafts(maxAgeMs: number): void {
    this.db.prepare("DELETE FROM jobs WHERE status = 'draft' AND created_at < ?").run(Date.now() - maxAgeMs);
  }

  jobIdsByStatus(status: JobStatus): string[] {
    return (
      this.db.prepare('SELECT id FROM jobs WHERE status = ? ORDER BY created_at').all(status) as { id: string }[]
    ).map((r) => r.id);
  }

  listJobs(chainId: ChainId, limit: number): Job[] {
    const rows = this.db
      .prepare("SELECT * FROM jobs WHERE chain_id = ? AND status <> 'draft' ORDER BY created_at DESC LIMIT ?")
      .all(chainId, limit) as unknown as JobDbRow[];
    return rows.map((r) => this.#view(toJobRecord(r)));
  }

  // ---------- Item ----------

  items(jobId: string): ItemRecord[] {
    return this.db
      .prepare('SELECT * FROM job_items WHERE job_id = ? ORDER BY position')
      .all(jobId) as unknown as ItemRecord[];
  }

  queuedIds(jobId: string): number[] {
    const rows = this.db.prepare("SELECT id FROM job_items WHERE job_id = ? AND status = 'queued' ORDER BY position").all(jobId);
    return (rows as { id: number }[]).map((r) => r.id);
  }

  /** How many wallets of a batch have one of these statuses. */
  countItems(jobId: string, ...statuses: ItemStatus[]): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM job_items WHERE job_id = ? AND status IN (${statuses.map(() => '?').join(', ')})`)
      .get(jobId, ...statuses) as { n: number };
    return row.n;
  }

  /** Puts all wallets with one of these statuses back into the queue. */
  queueItems(jobId: string, ...statuses: ItemStatus[]): void {
    this.db
      .prepare(`UPDATE job_items SET status = 'queued' WHERE job_id = ? AND status IN (${statuses.map(() => '?').join(', ')})`)
      .run(jobId, ...statuses);
    this.#sums.delete(jobId);
  }

  item(id: number): ItemRecord {
    const row = this.db.prepare('SELECT * FROM job_items WHERE id = ?').get(id) as ItemRecord | undefined;
    if (!row) throw new Error(`Item ${id} not found`);
    return row;
  }

  patchItem(id: number, patch: ItemPatch): void {
    const keys = Object.keys(patch) as (keyof ItemPatch)[];
    if (keys.length === 0) return;
    // Column names come from the ItemPatch type in the source code, never from user data.
    const columns = keys.map((k) => `${k} = ?`).join(', ');
    let update = this.#patches.get(columns);
    if (!update) {
      update = this.db.prepare(`UPDATE job_items SET ${columns} WHERE id = ?`);
      this.#patches.set(columns, update);
    }
    update.run(...keys.map((k) => patch[k] ?? null), id);
    this.#changed(this.#jobOfItem, id);
  }

  /** Forgets the totals of the batch that a wallet or a transaction belongs to. */
  #changed(jobOf: StatementSync, id: number): void {
    const row = jobOf.get(id) as { job_id: string | null } | undefined;
    if (row?.job_id) this.#sums.delete(row.job_id);
  }

  // ---------- Transactions ----------

  insertSignedTx(t: NewTx): TxRecord {
    const now = Date.now();
    this.db
      .prepare(
        // The same nonce and content give the same hash: signing a rejected transaction again reuses the old row.
        `INSERT INTO txs (job_id, item_id, purpose, chain_id, from_addr, to_addr, token, token_symbol, token_decimals,
           amount, value, nonce, gas_limit, gas_price, hash, raw, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'signed', ?, ?)
         ON CONFLICT (hash) DO UPDATE SET status = 'signed', raw = excluded.raw, error = NULL,
           job_id = excluded.job_id, item_id = excluded.item_id, updated_at = excluded.updated_at
         WHERE status IN ('rejected', 'dropped')`,
      )
      .run(
        t.job_id,
        t.item_id,
        t.purpose,
        t.chain_id,
        t.from_addr,
        t.to_addr,
        t.token,
        t.token_symbol,
        t.token_decimals,
        t.amount,
        t.value,
        t.nonce,
        t.gas_limit,
        t.gas_price,
        t.hash,
        t.raw,
        now,
        now,
      );
    return this.db.prepare('SELECT * FROM txs WHERE hash = ?').get(t.hash) as unknown as TxRecord;
  }

  /** Token transfers of this item that were once considered not to have reached the network. */
  abandonedTransfers(itemId: number): TxRecord[] {
    return this.db
      .prepare("SELECT * FROM txs WHERE item_id = ? AND purpose = 'transfer' AND status IN ('rejected', 'dropped')")
      .all(itemId) as unknown as TxRecord[];
  }

  tx(id: number): TxRecord {
    return this.db.prepare('SELECT * FROM txs WHERE id = ?').get(id) as unknown as TxRecord;
  }

  setTxStatus(
    id: number,
    status: TxStatus,
    extra: { error?: string | null; gasUsed?: bigint; fee?: bigint; blockNumber?: bigint } = {},
  ): void {
    const final = status !== 'signed' && status !== 'pending';
    this.db
      .prepare(
        `UPDATE txs SET status = ?, error = ?, gas_used = COALESCE(?, gas_used), fee = COALESCE(?, fee),
           block_number = COALESCE(?, block_number), raw = CASE WHEN ? THEN NULL ELSE raw END, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        status,
        extra.error ?? null,
        extra.gasUsed?.toString() ?? null,
        extra.fee?.toString() ?? null,
        extra.blockNumber?.toString() ?? null,
        final ? 1 : 0,
        Date.now(),
        id,
      );
    this.#changed(this.#jobOfTx, id);
  }

  unresolvedTxs(filter: { chainId?: ChainId; from?: Address; itemId?: number; jobId?: string } = {}): TxRecord[] {
    const where = [OPEN_TXS];
    const args: (string | number)[] = [];
    const only = (column: string, value: string | number | undefined): void => {
      if (value === undefined) return;
      where.push(`${column} = ?`);
      args.push(value);
    };
    only('chain_id', filter.chainId);
    only('from_addr', filter.from);
    only('item_id', filter.itemId);
    only('job_id', filter.jobId);
    return this.db
      .prepare(`SELECT * FROM ${where.join(' AND ')} ORDER BY from_addr, nonce, id`)
      .all(...args) as unknown as TxRecord[];
  }

  /** Highest nonce that is certainly used or pending. Ignores rejected and replaced transactions. */
  highestUsedNonce(chainId: ChainId, from: Address): number | null {
    // Starts at the newest one instead of using MAX(), which would read every transaction of the Master Gas Wallet.
    const row = this.db
      .prepare(
        `SELECT nonce FROM txs
         WHERE chain_id = ? AND from_addr = ? AND status IN ('signed', 'pending', 'success', 'reverted')
         ORDER BY nonce DESC LIMIT 1`,
      )
      .get(chainId, from) as { nonce: number } | undefined;
    return row?.nonce ?? null;
  }

  countTxs(chainId: ChainId): { pending: number; failed: number } {
    const count = (statuses: string): number =>
      (this.db.prepare(`SELECT COUNT(*) AS n FROM txs WHERE chain_id = ? AND status IN (${statuses})`).get(chainId) as { n: number }).n;
    return { pending: count("'signed', 'pending'"), failed: count("'reverted', 'rejected', 'dropped'") };
  }

  listTxs(f: TxFilter): Paged<TxRow> {
    const where = ['chain_id = ?'];
    const args: (string | number)[] = [f.chainId];
    if (f.purpose) {
      where.push('purpose = ?');
      args.push(f.purpose);
    }
    if (f.status) {
      where.push('status = ?');
      args.push(f.status);
    }
    if (f.search) {
      // instr instead of LIKE, so % and _ in the search text do not act as wildcards.
      where.push(
        '(instr(lower(hash), ?) OR instr(lower(from_addr), ?) OR instr(lower(to_addr), ?) OR instr(lower(COALESCE(token_symbol, ?)), ?))',
      );
      const s = f.search.toLowerCase();
      args.push(s, s, s, this.#coin(f.chainId), s);
    }
    const clause = where.join(' AND ');
    const { n } = this.db.prepare(`SELECT COUNT(*) AS n FROM txs WHERE ${clause}`).get(...args) as { n: number };
    const rows = this.db
      .prepare(`SELECT * FROM txs WHERE ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...args, f.limit, f.offset) as unknown as TxRecord[];
    return { rows: rows.map((r) => this.toTxRow(r)), total: n };
  }

  // ---------- Data for the interface ----------

  view(id: string): Job | null {
    const job = this.job(id);
    return job ? this.#view(job) : null;
  }

  /** One page of the wallets in a batch, with their transactions. */
  viewItems(jobId: string, { filter, search = '', limit, offset }: JobItemQuery): Paged<JobItem> {
    const q = search.trim().toLowerCase();
    // A label is text of the user and may contain letters that SQLite cannot turn into lower case, so it is left as it is.
    const from = `FROM job_items i LEFT JOIN wallets w ON w.address = i.wallet
      WHERE i.job_id = ? AND ${ITEM_FILTERS[filter]} AND (? = '' OR instr(lower(i.wallet), ?) OR instr(lower(w.label), ?))`;
    const { n } = this.db.prepare(`SELECT COUNT(*) AS n ${from}`).get(jobId, q, q, q) as { n: number };
    const items = this.db
      .prepare(`SELECT i.* ${from} ORDER BY i.position LIMIT ? OFFSET ?`)
      .all(jobId, q, q, q, limit, offset) as unknown as ItemRecord[];
    const txs = this.db.prepare('SELECT * FROM txs WHERE item_id = ? ORDER BY id');
    return {
      total: n,
      rows: items.map((i) => toJobItem(i, this.#label(i.wallet), (txs.all(i.id) as unknown as TxRecord[]).map((t) => this.toTxRow(t)))),
    };
  }

  #view(job: JobRecord): Job {
    return {
      id: job.id,
      chainId: job.chainId,
      kind: job.kind,
      status: job.status,
      token: job.token,
      destination: job.destination,
      mode: job.mode,
      fixedAmount: job.fixedAmount?.toString() ?? null,
      minBalance: job.minBalance?.toString() ?? null,
      autoFund: job.autoFund,
      autoSweep: job.autoSweep,
      concurrency: job.concurrency,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      funding: job.funding,
      warnings: job.warnings,
      ...this.#sumsOf(job),
    };
  }

  #sumsOf(job: JobRecord): JobSums {
    const known = this.#sums.get(job.id);
    if (known) return known;
    const rows = this.db
      .prepare(
        `SELECT status, COUNT(*) AS n, sum_units(amount) AS amount,
                sum_units(${job.kind === 'sweep' ? 'swept_bnb' : 'received_amount'}) AS moved,
                SUM(warning IS NOT NULL) AS warned,
                SUM(transfer_state = 'success') AS transferred,
                SUM(fund_state = 'success' AND transfer_state <> 'success' AND sweep_state <> 'success') AS stranded
         FROM job_items WHERE job_id = ? GROUP BY status`,
      )
      .all(job.id) as { status: ItemStatus; n: number; amount: string; moved: string; warned: number; transferred: number; stranded: number }[];
    const { fee } = this.db.prepare('SELECT sum_units(fee) AS fee FROM txs WHERE job_id = ?').get(job.id) as { fee: string };

    const of = (...s: ItemStatus[]): typeof rows => rows.filter((r) => s.includes(r.status));
    const eligible = rows.filter((r) => r.status !== 'ineligible');
    const count = (list: typeof rows, key: 'n' | 'warned' | 'transferred' | 'stranded' = 'n'): number => list.reduce((s, r) => s + r[key], 0);
    const units = (list: typeof rows, key: 'amount' | 'moved'): string => list.reduce((s, r) => s + BigInt(r[key]), 0n).toString();
    const retryable = of('failed', 'cancelled');
    const sums: JobSums = {
      totalAmount: units(eligible, 'amount'),
      movedAmount: units(eligible, 'moved'),
      actualGasFee: fee,
      totals: {
        items: count(rows),
        eligible: count(eligible),
        ineligible: count(of('ineligible')),
        completed: count(of('completed')),
        failed: count(of('failed', 'review')),
        skipped: count(of('skipped')),
        cancelled: count(of('cancelled')),
        inProgress: count(of('processing')),
        pending: count(of('pending')),
        withIssues: count(of('ineligible')) + count(eligible, 'warned'),
        retryable: count(retryable),
        unfinished: count(of('queued', 'processing', 'pending')),
        unswept: count(retryable, 'transferred'),
        stranded: count(retryable, 'stranded'),
      },
    };
    this.#sums.set(job.id, sums);
    return sums;
  }

  toTxRow(t: TxRecord): TxRow {
    const explorer = this.#explorer(t.chain_id);
    // Link only transactions that may exist on the network.
    const published = t.status !== 'rejected' && t.status !== 'signed';
    return {
      id: t.id,
      jobId: t.job_id,
      itemId: t.item_id,
      purpose: t.purpose,
      chainId: t.chain_id,
      from: t.from_addr,
      to: t.to_addr,
      token: t.token,
      tokenSymbol: t.token_symbol,
      tokenDecimals: t.token_decimals,
      amount: t.amount,
      nonce: t.nonce,
      gasLimit: t.gas_limit,
      gasPrice: t.gas_price,
      gasUsed: t.gas_used,
      fee: t.fee,
      hash: t.hash,
      status: t.status,
      error: t.error,
      blockNumber: t.block_number,
      createdAt: t.created_at,
      updatedAt: t.updated_at,
      explorerUrl: explorer && published ? `${explorer}/tx/${t.hash}` : null,
    };
  }
}

function toJobRecord(r: JobDbRow): JobRecord {
  return {
    id: r.id,
    chainId: r.chain_id,
    kind: r.kind,
    status: r.status,
    token:
      r.token && r.token_decimals !== null
        ? { address: r.token, symbol: r.token_symbol ?? '???', name: r.token_name ?? '', decimals: r.token_decimals }
        : null,
    destination: r.destination,
    mode: r.mode,
    fixedAmount: r.fixed_amount === null ? null : BigInt(r.fixed_amount),
    minBalance: r.min_balance === null ? null : BigInt(r.min_balance),
    autoFund: r.auto_fund === 1,
    autoSweep: r.auto_sweep === 1,
    concurrency: r.concurrency,
    funding: r.funding ? (JSON.parse(r.funding) as FundingSummary) : null,
    warnings: JSON.parse(r.warnings) as string[],
    createdAt: r.created_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  };
}

function toJobItem(i: ItemRecord, label: string, txs: TxRow[]): JobItem {
  return {
    id: i.id,
    wallet: i.wallet,
    label,
    status: i.status,
    reason: i.reason,
    warning: i.warning,
    tokenBalance: i.token_balance,
    amount: i.amount,
    currentBnb: i.current_bnb,
    requiredBnb: i.required_bnb,
    fundingBnb: i.funding_bnb,
    estimatedFee: i.estimated_fee,
    gasLimit: i.gas_limit,
    fundState: i.fund_state,
    transferState: i.transfer_state,
    sweepState: i.sweep_state,
    fundError: i.fund_error,
    transferError: i.transfer_error,
    sweepError: i.sweep_error,
    sweepNote: i.sweep_note,
    receivedAmount: i.received_amount,
    sweptBnb: i.swept_bnb,
    residualBnb: i.residual_bnb,
    txs,
  };
}
