/**
 * READ-ONLY check against the real networks: public RPCs, how fees are charged, well-known tokens, prices and how long
 * the balances of many wallets take. No private key, no signing, no transactions. It uses a public exchange wallet, so
 * there are balances to read, and random addresses that nobody uses.
 *
 * Usage: node scripts/live-check.ts [chain ID...]       LIVE_WALLETS=30000 sets the number of random addresses.
 */

import { randomBytes } from 'node:crypto';
import { getAddress } from 'viem';
import { DEFAULT_TOKENS } from '../server/core/defaultTokens.ts';
import { detectFeeModel } from '../server/core/fees.ts';
import { buildNetworks } from '../server/core/networks.ts';
import { mapLimit } from '../server/core/sync.ts';
import { Services } from '../server/services.ts';
import type { Address, ChainId } from '../shared/types.ts';
import { testConfig } from '../test/helpers/rig.ts';
import { EXAMPLE_TOKENS } from './example-tokens.ts';

/** A public Binance hot wallet, labelled on the block explorers. */
const PUBLIC_WALLET: Address = '0xF977814e90dA44bFA03b6295A0616a897441aceC';
const WALLETS = Number(process.env['LIVE_WALLETS'] ?? 2000);
const AT_ONCE = 5;
const asked = process.argv.slice(2).map(Number);
const chains = asked.length > 0 ? asked : [...buildNetworks(null).keys()];

async function checkNetwork(chainId: ChainId): Promise<string[]> {
  const services = new Services({ ...testConfig(''), localRpcUrl: null }, { dbPath: ':memory:' });
  const lines: string[] = [];
  const check = (ok: boolean, what: string): void => {
    lines.push(`  ${ok ? 'OK  ' : 'FAIL'} ${what}`);
    if (!ok) process.exitCode = 1;
  };
  try {
    services.selectNetwork(chainId);
    await services.probeNetwork();
    const { networkStatus, network } = services.state();
    lines.push(`\n== ${network.name} (${chainId}) ==`);
    // One public RPC that is down is not a failure as long as another one answers.
    for (const e of networkStatus.endpoints) {
      lines.push(`  ${e.healthy ? 'OK  ' : 'DOWN'} ${e.label}  ${e.latencyMs ?? '-'} ms  block ${e.blockNumber ?? '-'}  ${e.error ?? ''}`);
    }
    check(networkStatus.connected, 'connected');

    const chain = services.chain(chainId);
    const fees = await detectFeeModel(chain);
    check(fees === chain.fees, `fees: ${chain.fees}${fees === chain.fees ? '' : `, but the network looks like ${fees}`}`);
    const { minWei, maxWei } = services.settings.gasPolicy(chainId);
    const price = await chain.gasPrice();
    check(price * 2n < maxWei, `gas price ${Number(price) / 1e9} gwei, limits ${Number(minWei) / 1e9} to ${Number(maxWei) / 1e9}`);

    const builtIn = DEFAULT_TOKENS.get(chainId) ?? [];
    const onChain = builtIn.length > 0 ? await chain.tokenMetadata(builtIn.map((t) => t.address)) : [];
    const differing = builtIn.filter((t, i) => (['name', 'symbol', 'decimals'] as const).some((k) => t[k] !== onChain[i]?.[k]));
    check(differing.length === 0, `${builtIn.length} built-in tokens match their contracts ${differing.map((t) => t.address).join(', ')}`);
    services.portfolio.addDefaultTokens();

    const unused = Array.from({ length: WALLETS }, () => getAddress(`0x${randomBytes(20).toString('hex')}`));
    services.portfolio.addWallets([PUBLIC_WALLET, ...unused].map((address) => ({ address, label: '' })));
    const wanted = EXAMPLE_TOKENS[chainId] ?? [];
    if (wanted.length > 0) {
      const { added, known, errors } = await services.portfolio.addTokens(chainId, wanted);
      check(added.length + known.length === wanted.length, `${added.length + known.length}/${wanted.length} tokens recognised ${errors.map((e) => e.message).join(', ')}`);
    }
    const started = Date.now();
    await services.portfolio.scan(chainId);
    const { error, warnings } = services.portfolio.scanState;
    const unread = services.portfolio.unreadCount(chainId);
    check(!error && unread === 0, `read ${WALLETS + 1} wallets in ${((Date.now() - started) / 1000).toFixed(1)} s, ${unread} left ${error ?? ''}`);
    for (const w of warnings) lines.push(`       Warning: ${w}`);
    const p = services.portfolio.portfolio(chainId);
    for (const t of p.tokens) lines.push(`       ${t.symbol}  decimals=${t.decimals}  held by ${t.holderCount}  price=${t.priceUsd ?? '-'}`);
    lines.push(`       ${network.nativeSymbol}  held by ${p.nativeHolderCount}  price=${p.nativePriceUsd ?? '-'}`);
  } catch (err) {
    check(false, `stopped: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await services.close();
  }
  return lines;
}

await mapLimit(chains, AT_ONCE, async (id) => console.log((await checkNetwork(id)).join('\n')));
process.exit();
