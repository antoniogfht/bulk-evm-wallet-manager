/**
 * Demo mode: runs the app against a simulated EVM chain on this computer.
 * It does not connect to any real network and uses no real money. Data lives in data-demo and is created again on every run.
 *
 * DEMO_WALLETS=20000 creates more than the usual 12 wallets, to see how the app works with a long list.
 */

import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT_DIR } from '../server/config.ts';
import type { Address, AppState } from '../shared/types.ts';
import { newWallet, newWallets, until } from '../test/helpers/rig.ts';
import { BNB, TestChain } from '../test/helpers/testchain.ts';

const dataDir = join(ROOT_DIR, 'data-demo');
rmSync(dataDir, { recursive: true, force: true });
mkdirSync(dataDir);

console.log('Starting the simulated chain…');
const chain = await TestChain.start();
const usd = await chain.deploy('TestToken', ['Demo USD', 'DUSD', 18]);
const cake = await chain.deploy('TestToken', ['Demo Cake', 'DCAKE', 18]);
const fee = await chain.deploy('FeeToken');
const late = await chain.deploy('LateRevertToken');
const spam = await chain.deploy('TestToken', ['Visit demo-claim.xyz to claim', 'SPAM', 18]);

const wallets = newWallets(Math.max(12, Number(process.env['DEMO_WALLETS'] ?? 12)));
const master = newWallet();
const destination = newWallet();

// Uneven balances to cover every case: short of gas, already has gas, has no tokens.
/** Random balances of the wallets that `has` picks, in thousandths of `unit`. */
const balances = (has: (i: number) => boolean, min: number, max: number, unit = BNB): [Address, bigint][] =>
  wallets.flatMap((w, i) => (has(i) ? [[w.address, (BigInt(randomInt(min, max)) * unit) / 1000n]] : []));
await chain.setBalances([[master.address, BigInt(Math.ceil(wallets.length / 1000)) * BNB], ...balances((i) => i % 3 === 0, 3, 20)]);
await chain.setTokenBalances(usd, balances((i) => i % 12 !== 11, 1_000, 900_000));
await chain.setTokenBalances(cake, balances((i) => i % 2 === 0, 100, 90_000));
await chain.setTokenBalances(spam, wallets.map((w) => [w.address, 1_000_000n * BNB]));
for (const [i, w] of wallets.slice(0, 3).entries()) {
  await chain.mint(fee, w.address, BigInt(randomInt(10, 500)) * 10n ** 9n);
  if (i < 2) await chain.mint(late, w.address, 50n * BNB);
}

// Switch to one block per second only after loading the data, so each step is visible as on a real network.
await chain.automine(false);
await chain.rpc('evm_setIntervalMining', [1]);

writeFileSync(
  join(dataDir, 'source-wallets-demo.txt'),
  ['# TEST private keys, they only have a value on the simulated chain', ...wallets.map((w) => w.hex)].join('\r\n'),
);
writeFileSync(join(dataDir, 'master-gas-wallet-demo.txt'), master.hex);

const server = spawn(process.execPath, ['server/index.ts'], {
  cwd: ROOT_DIR,
  stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, LOCAL_RPC_URL: chain.url, DATA_DIR: dataDir, PORT: process.env['DEMO_PORT'] ?? '3300' },
});

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  server.kill();
  await chain.stop();
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  process.exit(0);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
// Windows reports SIGHUP when the window is closed with the X button.
process.on('SIGHUP', () => void stop());
server.once('exit', () => void stop());

let url = '';
await until(() => {
  try {
    ({ url } = JSON.parse(readFileSync(join(dataDir, 'runtime.json'), 'utf8')) as { url: string });
    return true;
  } catch {
    return false;
  }
}, 'the app to start', 20_000);

const { csrfToken } = (await (await fetch(`${url}/api/session`)).json()) as { csrfToken: string };
const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const res = await fetch(url + path, {
    method,
    headers: { 'x-bmw-token': csrfToken, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`${path}: ${await res.text()}`);
  return (await res.json()) as T;
};
await call('POST', '/api/networks/select', { chainId: 31337 });
const { settings } = await call<AppState>('GET', '/api/state');
await call('PUT', '/api/settings', {
  ...settings,
  batch: { ...settings.batch, confirmations: 1 },
});
await call('POST', '/api/tokens', { contracts: [usd, cake, fee, late, spam] });

console.log(`
DEMO MODE (simulated chain, no real money)

  Open in a browser:     ${url}
  Source wallet file:    ${join(dataDir, 'source-wallets-demo.txt')}
  Master Gas Wallet:     ${join(dataDir, 'master-gas-wallet-demo.txt')}
  Suggested destination: ${destination.address}

  Press Ctrl+C to stop. The demo data will be deleted.
`);
writeFileSync(join(dataDir, 'ready'), '');
