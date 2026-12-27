/**
 * Tokens that every scan reads together with the coin, without typing in their contracts. `scripts/live-check.ts`
 * compares name, symbol and decimals with the contract on each network.
 */

import type { Address, ChainId } from '../../shared/types.ts';
import type { TokenMetadata } from './chain.ts';

type Row = [address: Address, symbol: string, name: string, decimals: number];

const LUSDT: Row = ['0xD14d06cC2b464E92348310893b94F0855d9e3dc4', 'LUSDT', 'Lucid USDT', 6];

const ROWS: Record<ChainId, Row[]> = {
  1: [
    ['0xdAC17F958D2ee523a2206206994597C13D831ec7', 'USDT', 'Tether USD', 6],
    ['0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 'USDC', 'USD Coin', 6],
    ['0x6B175474E89094C44Da98b954EedeAC495271d0F', 'DAI', 'Dai Stablecoin', 18],
    ['0xdC035D45d973E3EC169d2276DDab16f1e407384F', 'USDS', 'USDS Stablecoin', 18],
  ],
  10: [
    ['0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', 'USDC', 'USD Coin', 6],
    ['0x01bFF41798a0BcF287b996046Ca68b395DbC1071', 'USD₮0', 'USD₮0', 6],
    ['0xe12D16104c86a0Adc9e69b1620c89B2210c732c8', 'USDC.e', 'Bridged USDC (Lucid)', 6],
    LUSDT,
  ],
  56: [
    ['0x55d398326f99059fF775485246999027B3197955', 'USDT', 'Tether USD', 18],
    ['0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', 'USDC', 'USD Coin', 18],
    ['0xc5f0f7b66764F6ec8C8Dff7BA683102295E16409', 'FDUSD', 'First Digital USD', 18],
    ['0x1AF3F329e8BE154074D8769D1FFa4eE058B1DBc3', 'DAI', 'Dai Token', 18],
    ['0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d', 'USD1', 'World Liberty Financial USD', 18],
  ],
  100: [
    ['0x2a22f9c3b484c3629090FeED35F17Ff8F88f76F0', 'USDC.e', 'Bridged USDC (Gnosis)', 6],
    ['0x420CA0f9B9b604cE0fd9C18EF134C705e5Fa3430', 'EURe', 'Monerium EURe', 18],
  ],
  137: [
    ['0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', 'USDC', 'USD Coin', 6],
    ['0xc2132D05D31c914a87C6611C10748AEb04B58e8F', 'USDT0', 'USDT0', 6],
    ['0x497C1b2b70a0004d4DCb0B959144D120d55F8900', 'USDC.e', 'Bridged USDC (Lucid)', 6],
    LUSDT,
  ],
  146: [
    ['0x29219dd400f2Bf60E5a23d13Be72B486D4038894', 'USDC', 'USDC', 6],
    ['0x6047828dc181963ba44974801FF68e538dA5eaF9', 'USDT', 'Tether USD', 6],
  ],
  204: [
    ['0x9e5AAC1Ba1a2e6aEd6b32689DFcF62A509Ca96f3', 'USDT', 'Tether USD', 18],
    ['0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb', 'FDUSD', 'First Digital USD', 18],
  ],
  8453: [
    ['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 'USDC', 'USD Coin', 6],
    LUSDT,
    ['0xb54c75DA7CdD957596215468F64C222a649Fb42F', 'USDC.e', 'Bridged USDC (Lucid)', 6],
  ],
  42161: [
    ['0xaf88d065e77c8cC2239327C5EDb3A432268e5831', 'USDC', 'USD Coin', 6],
    ['0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', 'USD₮0', 'USD₮0', 6],
  ],
  42220: [
    ['0xcebA9300f2b948710d2653dD7B07f33A8B32118C', 'USDC', 'USDC', 6],
    ['0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e', 'USD₮', 'Tether USD', 6],
  ],
  43114: [
    ['0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7', 'USDt', 'TetherToken', 6],
    ['0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', 'USDC', 'USD Coin', 6],
  ],
  59144: [
    ['0x176211869cA2b568f2A7D4EE941E073a821EE1ff', 'USDC', 'USDC', 6],
    LUSDT,
    ['0xEa5CF2f5240c3fb3Aa9ec0CC51b53B4C8CBb2f3d', 'USDC.e', 'Bridged USDC (Lucid)', 6],
  ],
  534352: [['0x06eFdBFf2a14a7c8E15944D1F4A48F9F95F663A4', 'USDC', 'USD Coin', 6]],
};

export const DEFAULT_TOKENS: ReadonlyMap<ChainId, TokenMetadata[]> = new Map(
  Object.entries(ROWS).map(([id, rows]) => [Number(id), rows.map(([address, symbol, name, decimals]) => ({ address, symbol, name, decimals }))]),
);
