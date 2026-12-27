import type { Address, ChainId, GasSettings, NetworkInfo } from '../../shared/types.ts';

export const MULTICALL3: Address = '0xcA11bde05977b3631167028862bE2a173976CA11';

/**
 * How a network charges a transaction. Each built-in network was compared with real transactions: the balance of the
 * sender before and after the block, minus the amount sent, must equal what the model predicts.
 *
 * - exact: gas used × gas price, and a plain transfer to a normal wallet always uses 21,000 gas.
 * - op: the same plus a data fee for layer 1, which a contract of the network predicts (OP Stack).
 * - scroll: like op, with a different contract.
 * - estimate: a plain transfer needs an amount of gas that changes over time (Arbitrum, and networks we do not know).
 */
export type FeeModel = 'exact' | 'op' | 'scroll' | 'estimate';

export interface NetworkDefaults {
  gas: Pick<GasSettings, 'priceMultiplierPct' | 'minGasPriceGwei' | 'maxGasPriceGwei' | 'masterReserveBnb'>;
  batch: { confirmations: number; receiptTimeoutSec: number };
}

/** Names of a network at the price APIs. */
export interface PriceNames {
  coin: string;
  llama: string;
  dex: string;
}

export interface NetworkDef extends Pick<NetworkInfo, 'chainId' | 'name' | 'nativeSymbol' | 'explorer' | 'isTest' | 'custom'> {
  fees: FeeModel;
  defaultRpcs: string[];
  defaults: NetworkDefaults;
  /** Never set for test networks: their coins have no value. */
  prices?: PriceNames;
}

const defaults = (
  [minGasPriceGwei, maxGasPriceGwei]: [min: string, max: string],
  priceMultiplierPct: number,
  masterReserveBnb: string,
  [confirmations, receiptTimeoutSec]: [blocks: number, seconds: number],
): NetworkDefaults => ({
  gas: { priceMultiplierPct, minGasPriceGwei, maxGasPriceGwei, masterReserveBnb },
  batch: { confirmations, receiptTimeoutSec },
});

type BuiltIn = Omit<NetworkDef, 'custom' | 'isTest'> & { isTest?: true };

/** Each public RPC below was called while building the app, returned the right chain ID and accepts web pages. */
const BUILT_IN: BuiltIn[] = [
  {
    chainId: 56,
    name: 'BNB Smart Chain',
    nativeSymbol: 'BNB',
    explorer: 'https://bscscan.com',
    fees: 'exact',
    defaultRpcs: [
      'https://bsc-dataseed.bnbchain.org',
      'https://bsc-dataseed1.defibit.io',
      'https://bsc-dataseed1.ninicoin.io',
      'https://bsc-rpc.publicnode.com',
    ],
    defaults: defaults(['0.05', '5'], 110, '0.001', [3, 90]),
    prices: { coin: 'binancecoin', llama: 'bsc', dex: 'bsc' },
  },
  {
    chainId: 1,
    name: 'Ethereum',
    nativeSymbol: 'ETH',
    explorer: 'https://etherscan.io',
    fees: 'exact',
    defaultRpcs: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://gateway.tenderly.co/public/mainnet'],
    // The base fee can rise 12.5% per block, so a little more headroom keeps transactions from getting stuck.
    defaults: defaults(['0.01', '30'], 125, '0.002', [2, 300]),
    prices: { coin: 'ethereum', llama: 'ethereum', dex: 'ethereum' },
  },
  {
    chainId: 8453,
    name: 'Base',
    nativeSymbol: 'ETH',
    explorer: 'https://basescan.org',
    fees: 'op',
    defaultRpcs: ['https://mainnet.base.org', 'https://base-rpc.publicnode.com', 'https://base.drpc.org'],
    defaults: defaults(['0.000001', '1'], 120, '0.0002', [3, 90]),
    prices: { coin: 'ethereum', llama: 'base', dex: 'base' },
  },
  {
    chainId: 42161,
    name: 'Arbitrum One',
    nativeSymbol: 'ETH',
    explorer: 'https://arbiscan.io',
    fees: 'estimate',
    defaultRpcs: ['https://arb1.arbitrum.io/rpc', 'https://arbitrum-one-rpc.publicnode.com', 'https://arbitrum.drpc.org'],
    defaults: defaults(['0.001', '2'], 120, '0.0002', [5, 90]),
    prices: { coin: 'ethereum', llama: 'arbitrum', dex: 'arbitrum' },
  },
  {
    chainId: 10,
    name: 'OP Mainnet',
    nativeSymbol: 'ETH',
    explorer: 'https://optimistic.etherscan.io',
    fees: 'op',
    defaultRpcs: ['https://mainnet.optimism.io', 'https://optimism-rpc.publicnode.com', 'https://optimism.drpc.org'],
    defaults: defaults(['0.000001', '1'], 120, '0.0002', [3, 90]),
    prices: { coin: 'ethereum', llama: 'optimism', dex: 'optimism' },
  },
  {
    chainId: 137,
    name: 'Polygon',
    nativeSymbol: 'POL',
    explorer: 'https://polygonscan.com',
    fees: 'exact',
    defaultRpcs: ['https://polygon.drpc.org', 'https://polygon.publicnode.com', 'https://gateway.tenderly.co/public/polygon'],
    defaults: defaults(['25', '2000'], 120, '0.5', [5, 180]),
    prices: { coin: 'polygon-ecosystem-token', llama: 'polygon', dex: 'polygon' },
  },
  {
    chainId: 43114,
    name: 'Avalanche',
    nativeSymbol: 'AVAX',
    explorer: 'https://snowtrace.io',
    fees: 'exact',
    defaultRpcs: [
      'https://api.avax.network/ext/bc/C/rpc',
      'https://avalanche-c-chain-rpc.publicnode.com',
      'https://avalanche.drpc.org',
    ],
    defaults: defaults(['0.001', '300'], 120, '0.01', [2, 90]),
    prices: { coin: 'avalanche-2', llama: 'avax', dex: 'avalanche' },
  },
  {
    chainId: 204,
    name: 'opBNB',
    nativeSymbol: 'BNB',
    explorer: 'https://opbnb.bscscan.com',
    fees: 'op',
    defaultRpcs: ['https://opbnb-mainnet-rpc.bnbchain.org', 'https://opbnb-rpc.publicnode.com'],
    defaults: defaults(['0.000001', '1'], 110, '0.0002', [3, 90]),
    prices: { coin: 'binancecoin', llama: 'op_bnb', dex: 'opbnb' },
  },
  {
    chainId: 59144,
    name: 'Linea',
    nativeSymbol: 'ETH',
    explorer: 'https://lineascan.build',
    fees: 'exact',
    defaultRpcs: ['https://rpc.linea.build', 'https://linea-rpc.publicnode.com', 'https://linea.drpc.org'],
    defaults: defaults(['0.001', '2'], 120, '0.0002', [3, 90]),
    prices: { coin: 'ethereum', llama: 'linea', dex: 'linea' },
  },
  {
    chainId: 534352,
    name: 'Scroll',
    nativeSymbol: 'ETH',
    explorer: 'https://scrollscan.com',
    fees: 'scroll',
    defaultRpcs: ['https://rpc.scroll.io', 'https://scroll-rpc.publicnode.com', 'https://scroll.drpc.org'],
    defaults: defaults(['0.000001', '1'], 120, '0.0002', [3, 120]),
    prices: { coin: 'ethereum', llama: 'scroll', dex: 'scroll' },
  },
  {
    chainId: 100,
    name: 'Gnosis',
    nativeSymbol: 'XDAI',
    explorer: 'https://gnosisscan.io',
    fees: 'exact',
    defaultRpcs: ['https://rpc.gnosischain.com', 'https://gnosis-rpc.publicnode.com', 'https://gnosis.drpc.org'],
    defaults: defaults(['0.001', '20'], 120, '0.01', [3, 120]),
    prices: { coin: 'xdai', llama: 'xdai', dex: 'gnosischain' },
  },
  {
    chainId: 42220,
    name: 'Celo',
    nativeSymbol: 'CELO',
    explorer: 'https://celoscan.io',
    fees: 'op',
    defaultRpcs: ['https://forno.celo.org', 'https://celo-rpc.publicnode.com', 'https://celo.drpc.org'],
    defaults: defaults(['1', '2000'], 120, '0.1', [3, 90]),
    prices: { coin: 'celo', llama: 'celo', dex: 'celo' },
  },
  {
    chainId: 146,
    name: 'Sonic',
    nativeSymbol: 'S',
    explorer: 'https://sonicscan.org',
    fees: 'exact',
    defaultRpcs: ['https://rpc.soniclabs.com', 'https://sonic-rpc.publicnode.com', 'https://sonic.drpc.org'],
    defaults: defaults(['1', '1000'], 110, '0.1', [3, 90]),
    prices: { coin: 'sonic-3', llama: 'sonic', dex: 'sonic' },
  },
  {
    chainId: 97,
    name: 'BNB Smart Chain Testnet',
    nativeSymbol: 'tBNB',
    explorer: 'https://testnet.bscscan.com',
    isTest: true,
    fees: 'exact',
    defaultRpcs: ['https://bsc-testnet-dataseed.bnbchain.org', 'https://bsc-testnet.drpc.org'],
    defaults: defaults(['0.05', '5'], 110, '0.001', [3, 90]),
  },
  {
    chainId: 11155111,
    name: 'Ethereum Sepolia',
    nativeSymbol: 'ETH',
    explorer: 'https://sepolia.etherscan.io',
    isTest: true,
    fees: 'exact',
    defaultRpcs: ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.drpc.org'],
    defaults: defaults(['0.000000001', '200'], 130, '0.001', [2, 180]),
  },
];

const complete = (n: BuiltIn): NetworkDef => ({ ...n, isTest: n.isTest ?? false, custom: false });

/** Networks with real assets that come with the app. The first one is selected on the first start. */
export const MAIN_CHAINS: readonly ChainId[] = BUILT_IN.filter((n) => !n.isTest).map((n) => n.chainId);

function localNetwork(url: string): NetworkDef {
  return complete({
    chainId: 31337,
    name: 'Local simulated chain',
    nativeSymbol: 'BNB',
    explorer: null,
    isTest: true,
    fees: 'exact',
    defaultRpcs: [url],
    defaults: defaults(['0.05', '5'], 110, '0.001', [3, 90]),
  });
}

export function buildNetworks(localRpcUrl: string | null): Map<ChainId, NetworkDef> {
  const map = new Map(BUILT_IN.map((n) => [n.chainId, complete(n)]));
  if (localRpcUrl) map.set(31337, localNetwork(localRpcUrl));
  return map;
}

/**
 * Contracts that show the network's own coin as if it were a token. Moving "all tokens" there would also move the coin
 * needed for the fee, so they are never listed and cannot be added.
 */
const COIN_AS_TOKEN: readonly [chainId: ChainId | null, address: string][] = [
  [137, '0x0000000000000000000000000000000000001010'],
  [42220, '0x471EcE3750Da237f93B8E339c536989b8978a438'],
  [null, '0xDeadDeAddeAddEAddeadDEaDDEAdDeaDDeAD0000'],
  [null, '0x000000000000000000000000000000000000800A'],
];

export const isCoinAsToken = (chainId: ChainId, address: string): boolean =>
  COIN_AS_TOKEN.some(([id, a]) => (id === null || id === chainId) && a.toLowerCase() === address.toLowerCase());
