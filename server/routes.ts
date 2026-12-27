/**
 * The application's API: validates each request and calls the services.
 *
 * Shared by the desktop app (Fastify on 127.0.0.1) and the web version (a worker inside the browser), so both run
 * exactly the same checks.
 */

import { getAddress, isAddress } from 'viem';
import { z } from 'zod';
import { fill, vietnameseOf } from '../shared/i18n.ts';
import { EXPORT_VI } from '../shared/messages.vi.ts';
import type { ApiErrorBody, Asset, Job, NetworkCandidate, Settings } from '../shared/types.ts';
import { searchKnown } from './core/customNetworks.ts';
import { AppError, errorMessage } from './core/errors.ts';
import { toCsv, toXlsx } from './core/exporter.ts';
import type { Table } from './core/exporter.ts';
import { MAX_MASTER_ACCOUNT } from '../shared/constants.ts';
import { looksLikeSecret, MAX_IMPORT_LINES } from './core/keyImport.ts';
import { log, redact } from './core/logger.ts';
import { MAX_TOKENS } from './core/portfolio.ts';
import { formatBnb, formatUnits, parseUnits } from './core/units.ts';
import { NATIVE } from './core/walletBook.ts';
import type { Services } from './services.ts';

export interface ApiRequest {
  body: unknown;
  params: unknown;
  query: unknown;
}

export interface ApiReply {
  header(name: string, value: string): ApiReply;
  send(body: Uint8Array): unknown;
}

export type ApiHandler = (req: ApiRequest, reply: ApiReply) => Promise<unknown>;

export interface ApiRouter {
  get(path: string, handler: ApiHandler): unknown;
  post(path: string, handler: ApiHandler): unknown;
  put(path: string, handler: ApiHandler): unknown;
}

/** Most wallets one request may name. More wallets than this fit in the list, but not into one batch. */
const MAX_WALLETS = MAX_IMPORT_LINES;
/** Enough for `MAX_IMPORT_LINES` lines with a key, its address and a label. */
export const MAX_IMPORT_CHARS = 16_000_000;

const address = z.string().refine((s) => isAddress(s, { strict: false }), 'Invalid address').transform((s) => getAddress(s));
const addresses = z.array(address).min(1).max(MAX_WALLETS);
/** 'native' = the network's own coin. */
const asset = z.union([z.literal(NATIVE), address]);
const search = z.string().trim().max(100).optional();
const flag = z.enum(['true', 'false']).transform((s) => s === 'true');
const page = { limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) };
const walletQuery = { search, holds: asset.optional(), unread: flag.optional() };
const amount = z.string().trim().max(100);
const password = z.string().max(1024);

/** One wallet of a seed phrase. Account 1 is the first one. */
const phraseWallet = z.object({ phrase: z.string().min(1).max(1000), account: z.number().int().min(1).max(MAX_MASTER_ACCOUNT) }).strict();

const schemas = {
  import: z.object({
    text: z.string().max(MAX_IMPORT_CHARS),
    dryRun: z.boolean(),
    /** Given for seed phrases: the number of wallets to take from each one. */
    accounts: z.number().int().min(1).max(MAX_WALLETS).optional(),
  }),
  addresses: z.object({ addresses }),
  label: z.object({ address, label: z.string().trim().max(60) }),
  password: z.object({ password }),
  changePassword: z.object({ current: password, next: password }),
  destroy: z.object({ confirm: z.literal('DELETE VAULT') }),
  lock: z.object({ force: z.boolean() }),
  tokens: z.object({ contracts: z.array(z.string().trim().max(100)).min(1).max(MAX_TOKENS) }),
  hideToken: z.object({ address, hidden: z.boolean() }),
  scan: z.object({ wallets: addresses.optional(), unread: z.boolean().optional() }),
  walletPage: z.object({ ...walletQuery, ...page, sort: z.enum(['index', 'bnb', 'usd', 'tokens']).default('index'), desc: flag.default(false) }),
  walletQuery: z.object(walletQuery),
  asset: z.object({ asset }),
  holdings: z.object({ ...page, asset: asset.optional(), hidden: flag.optional(), search }),
  master: z.union([
    z.object({ privateKey: z.string().min(1).max(200) }).strict(),
    z.object({ address }).strict(),
    phraseWallet,
  ]),
  phraseWallet,
  transfer: z.object({
    token: asset,
    sources: addresses,
    destination: z.string().max(100),
    mode: z.enum(['max', 'fixed', 'threshold']),
    fixedAmount: amount.nullable(),
    minBalance: amount.nullable(),
    autoFund: z.boolean(),
    autoSweep: z.boolean(),
    concurrency: z.number().int().min(1).max(20),
  }),
  sweep: z.object({ sources: addresses }),
  execute: z.object({ confirmDestination: z.string().max(60) }),
  retry: z.object({
    itemIds: z.array(z.number().int().positive()).max(MAX_WALLETS).nullable(),
    acknowledgeReview: z.boolean(),
  }),
  chain: z.object({ chainId: z.number().int().positive() }),
  detect: z.object({ rpcUrl: z.string().trim().min(1).max(500) }),
  addNetwork: z.object({
    rpcUrl: z.string().trim().min(1).max(500),
    name: z.string().max(200),
    nativeSymbol: z.string().max(100),
    explorer: z.string().max(500).nullable(),
    isTest: z.boolean(),
  }),
  known: z.object({ q: z.string().max(100).default('') }),
  rpcs: z.object({ urls: z.array(z.string().max(500)).max(10) }),
  itemQuery: z.object({ ...page, filter: z.enum(['all', 'eligible', 'issues', 'failed', 'active', 'done']).default('all'), search }),
  txQuery: z.object({
    ...page,
    purpose: z.enum(['fund', 'transfer', 'sweep']).optional(),
    status: z.enum(['signed', 'pending', 'success', 'reverted', 'rejected', 'dropped']).optional(),
    search,
  }),
};

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  // Name the field only. Never repeat the value, it could be a private key or a password.
  const issue = r.error.issues[0];
  throw new AppError('BAD_REQUEST', `Invalid request data (${issue?.path.join('.') || 'body'})`);
}

/** The error a client may see: known messages, or a redacted text without a stack. */
export function toApiError(err: unknown): { status: number; body: ApiErrorBody } {
  if (err instanceof AppError) {
    return { status: err.status, body: { error: { code: err.code, message: redact(err.message) } } };
  }
  const statusCode = (err as { statusCode?: number }).statusCode;
  if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) {
    return { status: statusCode, body: { error: { code: 'BAD_REQUEST', message: 'Invalid request' } } };
  }
  log.error(`Unexpected error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  return { status: 500, body: { error: { code: 'INTERNAL', message: `Error: ${redact(errorMessage(err)).slice(0, 300)}` } } };
}

export function registerRoutes(app: ApiRouter, services: Services): void {
  const { portfolio, vault, settings, engine, store, planner } = services;

  app.get('/api/state', async () => services.state());
  app.post('/api/activity', async () => {
    services.touch();
    return { ok: true };
  });

  // ---------- Vault ----------
  app.post('/api/vault/unlock', async (req) => ({
    keys: await services.unlock(parse(schemas.password, req.body).password),
  }));
  app.post('/api/vault/lock', async (req) => {
    await services.lock(parse(schemas.lock, req.body).force);
    return { ok: true };
  });
  app.post('/api/vault/enable', async (req) => {
    await vault.enableEncryption(parse(schemas.password, req.body).password);
    return { ok: true };
  });
  app.post('/api/vault/change-password', async (req) => {
    const b = parse(schemas.changePassword, req.body);
    await vault.changePassword(b.current, b.next);
    return { ok: true };
  });
  app.post('/api/vault/disable', async (req) => {
    await vault.disableEncryption(parse(schemas.password, req.body).password);
    return { ok: true };
  });
  app.post('/api/vault/destroy', async (req) => {
    parse(schemas.destroy, req.body);
    if (engine.activeJobId) throw new AppError('JOB_RUNNING', 'A batch is running', 409);
    vault.destroyStorage();
    return { ok: true };
  });

  // ---------- Wallets ----------
  app.get('/api/wallets', async (req) => portfolio.listWallets(services.chainId, parse(schemas.walletPage, req.query)));
  app.get('/api/wallets/addresses', async (req) => portfolio.findAddresses(services.chainId, parse(schemas.walletQuery, req.query)));
  app.get('/api/wallets/balances', async (req) => portfolio.assetWallets(services.chainId, parse(schemas.asset, req.query).asset));
  app.post('/api/wallets/holding', async (req) => ({
    count: portfolio.countHolding(services.chainId, parse(schemas.addresses, req.body).addresses),
  }));
  app.post('/api/wallets/import', async (req) => {
    const b = parse(schemas.import, req.body);
    const result = await services.importWallets(b.text, b.dryRun, b.accounts);
    if (result.added > 0 && !b.dryRun) portfolio.scanUnread(services.chainId);
    return result;
  });
  app.post('/api/wallets/delete', async (req) => {
    services.removeWallets(parse(schemas.addresses, req.body).addresses);
    return { ok: true };
  });
  app.post('/api/wallets/label', async (req) => {
    const b = parse(schemas.label, req.body);
    if (b.label && looksLikeSecret(b.label)) {
      throw new AppError('BAD_LABEL', 'This label looks like a seed phrase or a secret key. Labels are stored unencrypted, so they must not contain one');
    }
    portfolio.setLabel(b.address, b.label);
    return { ok: true };
  });

  // ---------- Tokens and balances ----------
  app.get('/api/portfolio', async () => portfolio.portfolio(services.chainId));
  app.get('/api/holdings', async (req) => portfolio.holdings(services.chainId, parse(schemas.holdings, req.query)));
  app.post('/api/tokens', async (req) => {
    const chainId = services.chainId;
    const result = await portfolio.addTokens(chainId, parse(schemas.tokens, req.body).contracts);
    if (result.added.length > 0) portfolio.scanUnread(chainId);
    return result;
  });
  app.post('/api/tokens/hide', async (req) => {
    const b = parse(schemas.hideToken, req.body);
    portfolio.setHidden(services.chainId, b.address, b.hidden);
    if (!b.hidden) portfolio.scanUnread(services.chainId);
    return { ok: true };
  });
  app.post('/api/tokens/delete', async (req) => {
    for (const a of parse(schemas.addresses, req.body).addresses) portfolio.removeToken(services.chainId, a);
    return { ok: true };
  });
  app.post('/api/scan', async (req) => {
    const { wallets, unread } = parse(schemas.scan, req.body);
    portfolio.startScan(services.chainId, wallets ? { wallets } : { unread: unread ?? false });
    return { ok: true };
  });
  app.post('/api/scan/stop', async () => {
    portfolio.stopScan();
    return { ok: true };
  });

  // ---------- Master Gas Wallet ----------
  app.post('/api/master', async (req) => {
    const b = parse(schemas.master, req.body);
    const master = await services.setMaster(b);
    await portfolio.refreshPair(services.chainId, master, null).catch(() => undefined);
    return { address: master };
  });
  app.post('/api/master/check', async (req) => ({ address: await services.phraseAddress(parse(schemas.phraseWallet, req.body)) }));
  app.post('/api/master/clear', async () => {
    services.clearMaster();
    return { ok: true };
  });

  // ---------- Transaction batches ----------
  const jobView = (id: string): Job => {
    const job = store.view(id);
    if (!job) throw new AppError('NOT_FOUND', 'Batch not found', 404);
    return job;
  };
  const jobId = (req: ApiRequest): string => parse(z.object({ id: z.uuid() }), req.params).id;

  app.get('/api/jobs', async () => store.listJobs(services.chainId, 100));
  app.get('/api/jobs/:id', async (req) => jobView(jobId(req)));
  app.get('/api/jobs/:id/items', async (req) => store.viewItems(jobId(req), parse(schemas.itemQuery, req.query)));
  app.get('/api/preview', async () => ({ progress: services.previewProgress }));
  app.post('/api/preview/stop', async () => {
    services.stopPreview();
    return { ok: true };
  });
  app.post('/api/jobs/transfer', async (req) => {
    const b = parse(schemas.transfer, req.body);
    const chainId = services.chainId;
    const toUnits = (v: string | null, decimals: number): bigint | null =>
      v === null || v === '' ? null : parseUnits(v, decimals);
    const contract: Asset = b.token;
    if (contract === NATIVE) {
      const { sources, destination, mode, concurrency } = b;
      const amounts = { fixedAmount: toUnits(b.fixedAmount, 18), minBalance: toUnits(b.minBalance, 18) };
      return jobView(await services.preview((run) => planner.planNativeTransfer(chainId, { sources, destination, mode, concurrency, ...amounts }, run)));
    }
    const token = portfolio.getToken(chainId, contract) ?? (await portfolio.addToken(chainId, contract));
    const amounts = { fixedAmount: toUnits(b.fixedAmount, token.decimals), minBalance: toUnits(b.minBalance, token.decimals) };
    return jobView(await services.preview((run) => planner.planTransfer(chainId, { ...b, token: contract, ...amounts }, run)));
  });
  app.post('/api/jobs/sweep', async (req) => {
    const { sources } = parse(schemas.sweep, req.body);
    const { concurrency } = settings.get().batch;
    return jobView(await services.preview((run) => planner.planSweep(services.chainId, sources, concurrency, run)));
  });
  app.post('/api/jobs/:id/execute', async (req) => {
    const id = jobId(req);
    const job = store.job(id);
    if (!job) throw new AppError('NOT_FOUND', 'Batch not found', 404);
    // The confirmation is checked on the server, so a broken interface cannot skip this step.
    const typed = parse(schemas.execute, req.body).confirmDestination.trim().toLowerCase();
    if (typed !== job.destination.slice(-6).toLowerCase()) {
      throw new AppError('CONFIRM_MISMATCH', 'The last 6 characters of the destination do not match');
    }
    if (job.chainId !== services.chainId) {
      throw new AppError('WRONG_NETWORK', 'This batch was created for a different network than the one selected', 409);
    }
    engine.start(id);
    return jobView(id);
  });
  app.post('/api/jobs/:id/cancel', async (req) => {
    await engine.cancel(jobId(req));
    return { ok: true };
  });
  app.post('/api/jobs/:id/resume', async (req) => {
    engine.resume(jobId(req));
    return { ok: true };
  });
  app.post('/api/jobs/:id/retry', async (req) => {
    const b = parse(schemas.retry, req.body);
    engine.retry(jobId(req), b.itemIds, b.acknowledgeReview);
    return { ok: true };
  });

  app.get('/api/txs', async (req) => {
    const q = parse(schemas.txQuery, req.query);
    return store.listTxs({ ...q, chainId: services.chainId });
  });

  // ---------- Networks ----------
  app.get('/api/networks/known', async (req) => searchKnown(parse(schemas.known, req.query).q));
  app.post('/api/networks/detect', async (req): Promise<NetworkCandidate> => {
    const { chainId, known, offeredAs, gasPrice, leavesDust } = await services.detectNetwork(parse(schemas.detect, req.body).rpcUrl);
    return { chainId, known, offeredAs, gasPrice, leavesDust };
  });
  app.post('/api/networks', async (req) => {
    const { rpcUrl, ...details } = parse(schemas.addNetwork, req.body);
    return services.addNetwork(rpcUrl, details);
  });
  app.post('/api/networks/select', async (req) => {
    services.selectNetwork(parse(schemas.chain, req.body).chainId);
    return { ok: true };
  });
  app.post('/api/networks/delete', async (req) => {
    services.removeNetwork(parse(schemas.chain, req.body).chainId);
    return { ok: true };
  });

  // ---------- Settings ----------
  app.put('/api/settings', async (req) => {
    // Gas limits belong to one network: a page that still shows another one must not save them here.
    const chainId = (req.body as Partial<Settings> | null)?.activeChainId;
    if (typeof chainId === 'number' && chainId !== services.chainId) {
      throw new AppError('WRONG_NETWORK', 'The selected network has changed. Reload the page and save again', 409);
    }
    return services.updateSettings(req.body);
  });
  app.put('/api/settings/rpcs', async (req) => {
    services.setCustomRpcs(services.chainId, parse(schemas.rpcs, req.body).urls);
    return { ok: true };
  });
  app.post('/api/network/probe', async () => {
    await services.probeNetwork();
    return services.state().networkStatus;
  });

  // ---------- File export ----------
  app.get('/api/export/:kind', async (req, reply) => {
    const { kind } = parse(
      z.object({ kind: z.enum(['wallets.csv', 'portfolio.csv', 'portfolio.xlsx', 'transactions.csv']) }),
      req.params,
    );
    const vietnamese = parse(z.object({ lang: z.enum(['en', 'vi']).default('en') }), req.query).lang === 'vi';
    const source =
      kind === 'wallets.csv' ? walletTable(services) : kind === 'transactions.csv' ? txTable(services) : holdingTable(services);
    const table = vietnamese ? vietnameseTable(source, kind === 'transactions.csv', coinOf(services)) : source;
    const xlsx = kind.endsWith('.xlsx');
    const sheet = 'Token balances';
    const body = xlsx ? await toXlsx(vietnamese ? (EXPORT_VI[sheet] ?? sheet) : sheet, table) : toCsv(table);
    return reply
      .header('Content-Type', xlsx ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${kind}"`)
      .send(body);
  });
}

// ---------- Export tables ----------

/** Translates column titles, transaction types and error sentences. Labels, token names and numbers stay as they are. */
function vietnameseTable([header = [], ...rows]: Table, isTxs: boolean, coin: string): Table {
  const withCoin = new Map(['Gas fee ({0})', 'Sweep {0}', 'Transfer {0}'].map((en) => [fill(en, [coin]), fill(EXPORT_VI[en] ?? en, [coin])]));
  const word = (s: string): string => EXPORT_VI[s] ?? withCoin.get(s) ?? s;
  return [
    header.map(word),
    ...(isTxs ? rows.map((r) => r.map((cell, i) => (i === 1 ? word(cell) : i === 9 ? vietnameseOf(cell) : cell))) : rows),
  ];
}

const time = (ms: number): string => new Date(ms).toLocaleString('sv-SE');
const usd = (micros: string | null): string => (micros === null ? '' : formatUnits(BigInt(micros), 6));

const coinOf = (s: Services): string => s.network(s.chainId).nativeSymbol;

const EVERYTHING = { limit: Infinity, offset: 0 };

function walletTable(s: Services): Table {
  const { rows } = s.portfolio.listWallets(s.chainId, { ...EVERYTHING, sort: 'index', desc: false });
  return [
    ['No.', 'Label', 'Wallet address', coinOf(s), 'Total USD', 'Token types', 'Updated at'],
    ...rows.map((w) => [
      String(w.index),
      w.label,
      w.address,
      w.bnb === null ? '' : formatBnb(BigInt(w.bnb)),
      usd(w.usdMicros),
      String(w.tokenCount),
      w.updatedAt ? time(w.updatedAt) : '',
    ]),
  ];
}

function holdingTable(s: Services): Table {
  return [
    ['Wallet', 'Label', 'Token', 'Token name', 'Contract address', 'Balance', 'USD value'],
    ...s.portfolio.assets(s.chainId).flatMap(({ asset, symbol, name, decimals }) =>
      s.portfolio
        .holdings(s.chainId, { ...EVERYTHING, asset })
        .rows.map((h) => [h.wallet, h.label, symbol, name, asset === NATIVE ? '' : asset, formatUnits(BigInt(h.balance), decimals), usd(h.usdMicros)]),
    ),
  ];
}

function txTable(s: Services): Table {
  const coin = coinOf(s);
  const labels = { fund: 'Fund gas', transfer: 'Transfer token', sweep: `Sweep ${coin}` };
  const { rows } = s.store.listTxs({ chainId: s.chainId, limit: -1, offset: 0 });
  return [
    ['Time', 'Type', 'From', 'To', 'Token', 'Amount', `Gas fee (${coin})`, 'Status', 'Tx hash', 'Error'],
    ...rows.map((t) => [
      time(t.createdAt),
      t.purpose === 'transfer' && t.token === null ? `Transfer ${coin}` : labels[t.purpose],
      t.from,
      t.to,
      t.tokenSymbol ?? coin,
      formatUnits(BigInt(t.amount), t.tokenDecimals ?? 18),
      t.fee === null ? '' : formatBnb(BigInt(t.fee)),
      t.status,
      t.hash,
      t.error ?? '',
    ]),
  ];
}
