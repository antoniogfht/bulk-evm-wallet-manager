/** HTTP layer: CSRF / DNS rebinding protection, mandatory confirmation, no key leaks. */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { english, generateMnemonic, mnemonicToAccount } from 'viem/accounts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/app.ts';
import { ROOT_DIR } from '../../server/config.ts';
import { addressFromKey } from '../../server/core/signer.ts';
import type { Address, AddTokensResult, AppState, ImportResult, Job, JobItem, Paged } from '../../shared/types.ts';
import { newWallet, newWallets, Rig } from '../helpers/rig.ts';
import { TestChain } from '../helpers/testchain.ts';
import { unzip } from '../helpers/unzip.ts';

const USDT = 10n ** 18n;
const HOST = 'localhost:3000';
let chain: TestChain;
let usdt: Address;
let rig: Rig;
let app: FastifyInstance;
let shutdowns = 0;

beforeAll(async () => {
  chain = await TestChain.start();
  usdt = await chain.deploy('TestToken', ['Tether USD', 'USDT', 18]);
});
afterAll(() => chain.stop());
beforeEach(() => {
  rig = new Rig(chain);
  shutdowns = 0;
  app = buildApp(rig.services, { webDir: null, shutdownToken: 'tat-app', onShutdown: () => shutdowns++ });
});
afterEach(async () => {
  await app.close();
  await rig.dispose();
});

type Res = { status: number; body: unknown; text: string; bytes: Buffer; headers: Record<string, unknown> };
async function call(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, headers: Record<string, string> = {}): Promise<Res> {
  const options: InjectOptions = {
    method,
    url,
    headers: { host: HOST, origin: `http://${HOST}`, 'sec-fetch-site': 'same-origin', 'x-bmw-token': rig.services.csrfToken, ...headers },
    ...(payload ? { payload } : {}),
  };
  for (const [k, v] of Object.entries(options.headers ?? {})) if (v === '') delete (options.headers as Record<string, string>)[k];
  const r = await app.inject(options);
  let body: unknown = null;
  try {
    body = r.json();
  } catch {
    // The response is not JSON (CSV, XLSX).
  }
  return { status: r.statusCode, body, text: r.body, bytes: r.rawPayload, headers: r.headers };
}

describe('blocks access from other websites', () => {
  it.each([
    ['Foreign Host (DNS rebinding)', { host: 'evil.com', origin: '' }],
    ['Host that imitates localhost', { host: 'localhost.evil.com', origin: '' }],
    ['Foreign Origin', { origin: 'https://evil.com' }],
    ['Origin on localhost with another port', { origin: 'http://localhost:5555' }],
    ['Origin null (iframe sandbox)', { origin: 'null' }],
    ['Sec-Fetch-Site cross-site', { 'sec-fetch-site': 'cross-site', origin: '' }],
    ['Sec-Fetch-Site same-site (another app on localhost)', { 'sec-fetch-site': 'same-site', origin: '' }],
    ['Missing token', { 'x-bmw-token': '' }],
    ['Wrong token', { 'x-bmw-token': 'x'.repeat(43) }],
  ])('%s', async (_name, headers) => {
    for (const [m, u] of [['GET', '/api/state'], ['GET', '/api/wallets'], ['POST', '/api/scan']] as const) {
      expect((await call(m, u, m === 'POST' ? {} : undefined, headers as Record<string, string>)).status).toBe(403);
    }
  });

  it('another page cannot read the session token', async () => {
    expect((await call('GET', '/api/session', undefined, { 'sec-fetch-site': 'cross-site', origin: '' })).status).toBe(403);
    expect((await call('GET', '/api/session', undefined, { origin: 'https://evil.com' })).status).toBe(403);
    const ok = await call('GET', '/api/session');
    expect(ok.status).toBe(200);
    expect(ok.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('sends a strict CSP and refuses to be framed', async () => {
    const { headers } = await call('GET', '/api/state');
    expect(headers['content-security-policy']).toContain("script-src 'self'");
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['cache-control']).toBe('no-store');
  });

  it('only the script with the token can stop the app', async () => {
    expect((await call('POST', '/api/shutdown')).status).toBe(403);
    expect((await call('POST', '/api/shutdown', undefined, { 'x-bmw-shutdown': 'wrong' })).status).toBe(403);
    expect((await call('POST', '/api/shutdown', undefined, { 'x-bmw-shutdown': 'tat-app' })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 120));
    expect(shutdowns).toBe(1);
  });
});

describe('the whole flow through the API', () => {
  it('import -> preview -> confirm -> run -> history, and no response contains a private key', async () => {
    const wallets = newWallets(2);
    const dest = newWallet();
    const responses: string[] = [];
    const api = async (...args: Parameters<typeof call>): Promise<Res> => {
      const r = await call(...args);
      responses.push(r.text);
      return r;
    };
    await chain.setBalance(rig.master.address, 10n ** 18n);
    for (const w of wallets) await chain.mint(usdt, w.address, 5n * USDT);

    const text = wallets.map((w) => w.hex).join('\n');
    const dry = (await api('POST', '/api/wallets/import', { text, dryRun: true })).body as ImportResult;
    expect(dry).toMatchObject({ added: 2, duplicates: 0, errorCount: 0, sample: wallets.map((w) => w.address) });
    expect(rig.services.vault.size).toBe(0);
    await api('POST', '/api/wallets/import', { text, dryRun: false });
    const again = (await api('POST', '/api/wallets/import', { text, dryRun: false })).body as ImportResult;
    expect(again).toMatchObject({ added: 0, duplicates: 2 });
    expect((await api('POST', '/api/master', { privateKey: rig.master.hex })).status).toBe(200);
    const { added } = (await api('POST', '/api/tokens', { contracts: [usdt] })).body as AddTokensResult;
    expect(added.map((t) => t.symbol)).toEqual(['USDT']);

    const body = {
      token: usdt,
      sources: wallets.map((w) => w.address),
      destination: dest.address,
      mode: 'max',
      fixedAmount: null,
      minBalance: null,
      autoFund: true,
      autoSweep: true,
      concurrency: 2,
    };
    const job = (await api('POST', '/api/jobs/transfer', body)).body as Job;
    expect(job.status).toBe('draft');

    // Without the right confirmation the server refuses, even if the interface is broken.
    for (const confirmDestination of ['', '000000', dest.address.slice(-5)]) {
      const r = await api('POST', `/api/jobs/${job.id}/execute`, { confirmDestination });
      expect(r.status).toBe(400);
    }
    expect(await chain.txCount(rig.master.address)).toBe(0);
    expect((await api('POST', `/api/jobs/${job.id}/execute`, { confirmDestination: dest.address.slice(-6) })).status).toBe(200);
    await rig.services.engine.idle();

    const done = (await api('GET', `/api/jobs/${job.id}`)).body as Job;
    expect(done.status).toBe('completed');
    expect(await chain.tokenBalance(usdt, dest.address)).toBe(10n * USDT);
    const txs = (await api('GET', '/api/txs?purpose=fund')).body as { total: number };
    expect(txs.total).toBe(2);
    expect(((await api('GET', `/api/txs?search=${dest.address.slice(0, 12)}`)).body as { total: number }).total).toBe(2);
    expect(((await api('GET', '/api/txs?search=%25')).body as { total: number }).total).toBe(0);

    await api('GET', '/api/state');
    await api('GET', '/api/wallets');
    await api('GET', '/api/portfolio');
    await api('GET', '/api/export/wallets.csv');
    await api('GET', '/api/export/transactions.csv');
    const all = responses.join('\n').toLowerCase();
    for (const w of [...wallets, rig.master]) expect(all).not.toContain(w.hex.slice(2));
  });

  it('collects BNB through the API: token "native", the destination must still be confirmed', async () => {
    const wallets = newWallets(2);
    const dest = newWallet();
    await rig.importWallets(wallets);
    for (const w of wallets) await chain.setBalance(w.address, 10n ** 17n);
    const body = {
      token: 'native',
      sources: wallets.map((w) => w.address),
      destination: dest.address,
      mode: 'fixed',
      fixedAmount: '0.025',
      minBalance: null,
      autoFund: true,
      autoSweep: true,
      concurrency: 2,
    };
    const job = (await call('POST', '/api/jobs/transfer', body)).body as Job;
    // Funding and sweeping make no sense for BNB, so the server turns them off whatever the interface sends.
    expect(job).toMatchObject({ status: 'draft', kind: 'transfer', token: null, autoFund: false, autoSweep: false });
    const items = (await call('GET', `/api/jobs/${job.id}/items`)).body as Paged<JobItem>;
    expect(items.rows.map((i) => i.amount)).toEqual(['25000000000000000', '25000000000000000']);
    expect((await call('POST', `/api/jobs/${job.id}/execute`, { confirmDestination: '000000' })).status).toBe(400);
    expect((await call('POST', `/api/jobs/${job.id}/execute`, { confirmDestination: dest.address.slice(-6) })).status).toBe(200);
    await rig.services.engine.idle();
    expect(await chain.balance(dest.address)).toBe(5n * 10n ** 16n);
    const csv = (await call('GET', '/api/export/transactions.csv')).text;
    expect(csv).toContain('Transfer BNB');
    expect(csv).not.toContain('Transfer token');
    // The Vietnamese version changes only column titles, transaction types and error sentences. Every number stays the same.
    expect(csv.split('\r\n')[0]).toContain('Time,Type,From,To,Token,Amount,Gas fee (BNB),Status,Tx hash,Error');
    const vietnamese = (await call('GET', '/api/export/transactions.csv?lang=vi')).text;
    expect(vietnamese.split('\r\n')[0]).toContain('Thời gian,Loại,Từ ví,Đến ví,Token,Số lượng,Phí gas (BNB),Trạng thái,Tx hash,Lỗi');
    expect(vietnamese.split('\r\n').slice(1)).toEqual(csv.replaceAll('Transfer BNB', 'Chuyển BNB').split('\r\n').slice(1));
    expect((await call('GET', '/api/export/wallets.csv?lang=vi')).text).toContain('STT,Nhãn,Địa chỉ ví,BNB,Tổng USD,Số loại token,Cập nhật lúc');
    expect((await call('GET', '/api/export/wallets.csv')).text).toContain('No.,Label,Wallet address,BNB,Total USD,Token types,Updated at');
    expect((await call('GET', '/api/export/wallets.csv?lang=xx')).status).toBe(400);
    expect((await call('POST', '/api/jobs/transfer', { ...body, token: 'bnb' })).status).toBe(400);
  });

  it('pages, filters and selects wallets, holdings and the wallets of a batch', async () => {
    const wallets = newWallets(3);
    const [a, b, c] = wallets.map((w) => w.address) as [Address, Address, Address];
    await rig.importWallets(wallets);
    await chain.setBalance(rig.master.address, 10n ** 18n);
    await rig.services.setMaster({ privateKey: rig.master.hex });
    await chain.mint(usdt, a, 5n * USDT);
    await chain.mint(usdt, b, 7n * USDT);
    await call('POST', '/api/tokens', { contracts: [usdt] });
    const scanned = async (): Promise<AppState> => {
      for (;;) {
        const state = (await call('GET', '/api/state')).body as AppState;
        if (!state.scan.running) return state;
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    const get = async <T>(url: string): Promise<T> => {
      const r = await call('GET', url);
      expect(r.status).toBe(200);
      return r.body as T;
    };
    expect((await scanned()).dashboard.unreadWallets).toBe(0);

    expect(await get('/api/wallets/addresses')).toEqual([a, b, c]);
    expect(await get(`/api/wallets/addresses?holds=${usdt}`)).toEqual([a, b]);
    expect(await get(`/api/wallets?holds=${usdt}&limit=1&offset=1`)).toMatchObject({ total: 2, rows: [{ address: b, tokenCount: 1 }] });
    expect((await get<{ balance: string }[]>(`/api/wallets/balances?asset=${usdt}`)).map((w) => w.balance)).toEqual([`${5n * USDT}`, `${7n * USDT}`, '0']);
    expect((await call('POST', '/api/wallets/holding', { addresses: [a, c] })).body).toEqual({ count: 1 });
    expect(await get(`/api/holdings?asset=${usdt}&limit=1`)).toMatchObject({ total: 2, rows: [{ wallet: b }] });
    for (const url of ['/api/wallets?limit=201', '/api/wallets?sort=x', '/api/wallets/balances?asset=x', '/api/holdings?offset=-1']) {
      expect((await call('GET', url)).status).toBe(400);
    }

    // Hiding a token takes it out of the scan, removing it forgets it.
    await call('POST', '/api/tokens/hide', { address: usdt, hidden: true });
    expect(await get('/api/holdings')).toMatchObject({ total: 0 });
    expect(await get('/api/holdings?hidden=true')).toMatchObject({ total: 2 });
    await call('POST', '/api/tokens/hide', { address: usdt, hidden: false });
    expect((await scanned()).dashboard.unreadWallets).toBe(0);
    expect((await call('POST', '/api/scan', {})).status).toBe(200);
    expect((await call('POST', '/api/scan', {})).status).toBe(409);
    expect((await call('POST', '/api/scan/stop')).status).toBe(200);
    expect((await scanned()).scan.phase).toBe('Stopped');

    expect(await get('/api/preview')).toEqual({ progress: null });
    expect((await call('POST', '/api/preview/stop')).status).toBe(200);
    const body = { token: usdt, sources: [a, b, c], destination: newWallet().address, mode: 'max', fixedAmount: null, minBalance: null };
    const job = (await call('POST', '/api/jobs/transfer', { ...body, autoFund: true, autoSweep: false, concurrency: 1 })).body as Job;
    const items = `/api/jobs/${job.id}/items`;
    expect(await get(items)).toMatchObject({ total: 3 });
    expect(await get(`${items}?filter=eligible`)).toMatchObject({ total: 2 });
    expect(await get(`${items}?filter=issues`)).toMatchObject({ total: 1, rows: [{ wallet: c }] });
    expect(await get(`${items}?search=${b.slice(4, 20)}`)).toMatchObject({ total: 1, rows: [{ wallet: b }] });
    expect((await call('GET', `${items}?filter=x`)).status).toBe(400);
  });

  it("never returns the user's own RPC URLs", async () => {
    await call('PUT', '/api/settings/rpcs', { urls: [`${chain.url}/SECRET-RPC`] });
    const state = await call('GET', '/api/state');
    expect(state.text).not.toContain('SECRET-');
    expect((state.body as AppState).secrets).toEqual({ customRpcCount: 1, customRpcSource: 'memory' });
  });

  it('refuses bad input without repeating its content', async () => {
    const secret = newWallet().hex;
    const r = await call('POST', '/api/wallets/label', { address: secret, label: 'x' });
    expect(r.status).toBe(400);
    expect(r.text).not.toContain(secret.slice(2, 20));
    // Settings of another network than the selected one, and settings that are not complete.
    expect((await call('PUT', '/api/settings', { activeChainId: 1 })).status).toBe(409);
    expect((await call('PUT', '/api/settings', { activeChainId: 31337 })).status).toBe(400);
    expect((await call('POST', '/api/networks/select', { chainId: 987654321 })).status).toBe(400);
    expect((await call('GET', '/api/jobs/not-a-uuid')).status).toBe(400);
    expect((await call('GET', '/api/export/..%2F..%2Fapp.db')).status).toBe(400);
  });

  it('the XLSX export can be downloaded', async () => {
    const r = await call('GET', '/api/export/portfolio.xlsx');
    expect(r.status).toBe(200);
    expect(r.headers['content-disposition']).toContain('portfolio.xlsx');
    expect(unzip(r.bytes).get('xl/workbook.xml')).toContain('Token balances');
    expect(unzip((await call('GET', '/api/export/portfolio.xlsx?lang=vi')).bytes).get('xl/workbook.xml')).toContain('So du token');
  });

  it('the browser has to ask for a new interface, so an update shows at once', async () => {
    const web = buildApp(rig.services, { webDir: join(ROOT_DIR, 'web'), shutdownToken: 'tat-app', onShutdown: () => undefined });
    const page = await web.inject({ url: '/', headers: { host: HOST } });
    expect(page.statusCode).toBe(200);
    expect(page.headers['cache-control']).toBe('no-cache');
    await web.close();
  });

  it('imports seed phrases: the wallets get their keys, the phrase is not kept', async () => {
    const phrase = generateMnemonic(english);
    const expected = [0, 1, 2].map((addressIndex) => mnemonicToAccount(phrase, { addressIndex }).address);
    const dry = (await call('POST', '/api/wallets/import', { text: phrase, dryRun: true, accounts: 3 })).body as ImportResult;
    expect(dry).toMatchObject({ added: 3, errorCount: 0, sample: expected });
    expect(rig.services.vault.has(expected[0] as Address)).toBe(false);
    const done = await call('POST', '/api/wallets/import', { text: phrase, dryRun: false, accounts: 3 });
    expect(done.body).toMatchObject({ added: 3 });
    for (const address of expected) {
      expect(rig.services.vault.withKey(address, addressFromKey)).toBe(address);
    }
    // `test:web` keeps the database in memory. There, `web-check.ts` looks at the saved files.
    const files = ['app.db', 'app.db-wal'].map((f) => join(rig.dir, f)).filter((f) => existsSync(f));
    for (const file of files) expect(readFileSync(file).includes(phrase)).toBe(false);
    // Without `accounts` the list holds private keys, and a phrase is refused.
    const asKey = (await call('POST', '/api/wallets/import', { text: phrase, dryRun: false })).body as ImportResult;
    expect(asKey).toMatchObject({ added: 0, errorCount: 1 });
    expect((await call('POST', '/api/wallets/import', { text: phrase, dryRun: true, accounts: 0 })).status).toBe(400);
  });

  it('sets the Master Gas Wallet from one wallet of a seed phrase', async () => {
    const phrase = generateMnemonic(english);
    const third = mnemonicToAccount(phrase, { addressIndex: 2 }).address;
    expect((await call('POST', '/api/master/check', { phrase, account: 3 })).body).toEqual({ address: third });
    expect(rig.services.vault.size).toBe(0);
    expect((await call('POST', '/api/master', { phrase, account: 3 })).body).toEqual({ address: third });
    expect(rig.services.settings.masterAddress()).toBe(third);
    // Only this wallet, and it does not join the list of source wallets.
    expect(rig.services.vault.size).toBe(1);
    expect(rig.services.vault.withKey(third, addressFromKey)).toBe(third);
    expect(rig.services.portfolio.walletCount).toBe(0);

    const twice = await call('POST', '/api/master', { phrase: `${phrase}\n${generateMnemonic(english)}`, account: 1 });
    expect(twice).toMatchObject({ status: 400, body: { error: { message: 'Enter exactly one seed phrase' } } });
    const wrong = await call('POST', '/api/master/check', { phrase: phrase.split(' ').slice(1).join(' '), account: 1 });
    expect(wrong.status).toBe(400);
    expect(wrong.text).toContain('This line has 11');
    for (const account of [0, 1001, 1.5]) expect((await call('POST', '/api/master', { phrase, account })).status).toBe(400);
    expect(rig.services.settings.masterAddress()).toBe(third);
  });

  it('locks the wallets and manages the encrypted vault through the API', async () => {
    const w = newWallet();
    await call('POST', '/api/wallets/import', { text: w.hex, dryRun: false });
    expect((await call('POST', '/api/vault/enable', { password: 'ngan' })).status).toBe(400);
    expect((await call('POST', '/api/vault/enable', { password: 'test-Password-123' })).status).toBe(200);
    expect((await call('POST', '/api/vault/lock', { force: false })).status).toBe(200);
    expect(((await call('GET', '/api/state')).body as AppState).vault).toMatchObject({ locked: true, keysInMemory: 0 });
    expect((await call('POST', '/api/wallets/import', { text: newWallet().hex, dryRun: false })).status).toBe(423);
    expect((await call('POST', '/api/vault/unlock', { password: 'wrong-password-00' })).status).toBe(401);
    expect((await call('POST', '/api/vault/unlock', { password: 'test-Password-123' })).body).toEqual({ keys: 1 });
  });
});
