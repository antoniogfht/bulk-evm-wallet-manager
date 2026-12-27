/** Typed on-chain reads, combined through Multicall3 when possible. */

import { decodeFunctionResult, encodeFunctionData, getAddress, hexToBigInt, hexToString, parseAbi } from 'viem';
import type { Hex } from 'viem';
import type { Address, ChainId, Hash } from '../../shared/types.ts';
import { errorMessage } from './errors.ts';
import { MULTICALL3 } from './networks.ts';
import type { FeeModel } from './networks.ts';
import { INSUFFICIENT_RE, RpcCallError, RpcUnavailableError } from './rpc.ts';
import type { BroadcastResult, RpcPool } from './rpc.ts';
import { mapLimit, sleep } from './sync.ts';

export const erc20Abi = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function transfer(address,uint256) returns (bool)',
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
]);

const multicallAbi = parseAbi([
  'struct Call3 { address target; bool allowFailure; bytes callData; }',
  'struct Result { bool success; bytes returnData; }',
  'function aggregate3(Call3[] calls) payable returns (Result[] returnData)',
  'function getEthBalance(address) view returns (uint256)',
]);

/**
 * A tiny program that `eth_call` runs without storing it anywhere. It takes the addresses packed behind its own code
 * and answers with the first 23 bytes of the code of each of them, after one zero byte (an answer must not begin with
 * 0xef): for (i = 0, o = len + 1; i < len; i += 20, o += 23) extcodecopy(mload(i) >> 96, o, 0, 23); return(len, o - len)
 */
const READ_CODES = '603580380380916000398060010160005b82811015602e576017600083835160601c3c60140190601701906010565b5081900390f3';
/** Hex characters for one wallet: the whole code of a wallet that delegated through EIP-7702 has 23 bytes. */
const CODE_CHARS = 46;
/** The answer may have at most 24,576 bytes. */
const CODES_PER_CALL = 500;

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
/** Calls in one request. Nearly every public RPC answers this many; where it is too much, a scan finds out what works. */
const CALLS_PER_BATCH = 1000;
/** A request this small does not fail because of its size. */
const SMALLEST_BATCH = 100;
/** Without Multicall3 each balance is a request of its own. */
const CALLS_WITHOUT_MULTICALL = 40;
/** How long a smaller size stays in use, in ms. After that the full size is tried again. */
const SIZE_MEMORY = 10 * 60_000;
/** Stops a malicious token from using up the gas of a whole multicall batch. */
const MULTICALL_GAS = 45_000_000n;
/** After this many failures a token contract is not asked again in the same run, see `isBroken`. */
const MAX_STRIKES = 3;
/** After this time every honest node has seen the last transaction, in ms. */
const SETTLED_AFTER = 60_000;
/** Most rate limits count per second or per minute. A scan waits a little longer than that before it gives up, in ms. */
const LIMIT_PATIENCE = 75_000;
/** Some RPCs call a large request "too many". After this time without any answer a scan tries smaller ones, in ms. */
const SAME_SIZE_PATIENCE = 20_000;

export interface Receipt {
  status: 'success' | 'reverted';
  blockNumber: bigint;
  gasUsed: bigint;
  effectiveGasPrice: bigint;
  /** Charged beyond gas × gas price, on networks that report it. */
  extraFee: bigint;
  logs: { address: string; topics: string[]; data: Hex }[];
}

export interface TokenMetadata {
  address: Address;
  name: string;
  symbol: string;
  decimals: number;
}

export interface BalanceQuery {
  wallet: Address;
  /** null = the network's own coin. */
  token: Address | null;
}

/** Some wallets of a scan, with all their assets. */
export interface BalancePart {
  wallets: Address[];
  /** One value per asset for each wallet, in order. null = could not be read. */
  values: (bigint | null)[];
}

export interface ReadOptions {
  /** Many reads for display: shared between the RPCs, and without waiting for the newest block. */
  bulk?: boolean;
  /** Any RPC may answer, see `RequestOptions.balance`. */
  balance?: boolean;
  signal?: AbortSignal | undefined;
}

interface RawCall {
  to: Address;
  data: Hex;
  /** Asks Multicall3 for the coin balance of a wallet. */
  isCoin?: boolean;
}

interface Conduct {
  worked: boolean;
  /** Failed answers, together with others or alone. */
  failed: number;
  /** Failures of a request that asked nothing else, so this contract broke every larger one too. */
  alone: number;
}

/** One run of reads, with what it has learned about the contracts. */
interface Run extends ReadOptions {
  contracts: Map<Address, Conduct>;
  /** Time of the last answer, or of the start. */
  answeredAt: number;
}

const newRun = (options: ReadOptions): Run => ({ ...options, contracts: new Map(), answeredAt: performance.now() });

function conductOf(run: Run, contract: Address): Conduct {
  let conduct = run.contracts.get(contract);
  if (!conduct) run.contracts.set(contract, (conduct = { worked: false, failed: 0, alone: 0 }));
  return conduct;
}

/** A contract that never worked, or that burns all the gas now and then, costs many requests for every wallet. */
function isBroken(run: Run, contract: Address): boolean {
  const { worked, failed, alone } = conductOf(run, contract);
  return alone >= MAX_STRIKES || (!worked && failed >= MAX_STRIKES);
}

const hex = (n: bigint): Hex => `0x${n.toString(16)}`;
const balanceOfData = (wallet: Address): Hex =>
  encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [wallet] });
const balanceCall = ({ wallet, token }: BalanceQuery): RawCall =>
  token
    ? { to: token, data: balanceOfData(wallet) }
    : {
        to: MULTICALL3,
        data: encodeFunctionData({ abi: multicallAbi, functionName: 'getEthBalance', args: [wallet] }),
        isCoin: true,
      };

export function transferData(to: Address, amount: bigint): Hex {
  return encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, amount] });
}

/** Removes control and bidirectional characters, which scam tokens use to disguise their names. */
export function cleanText(s: string, max: number): string {
  return s
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g, '')
    .trim()
    .slice(0, max);
}

function decodeText(data: Hex): string {
  if (data === '0x') return '';
  try {
    return decodeFunctionResult({ abi: erc20Abi, functionName: 'name', data });
  } catch {
    // Some old tokens return bytes32 instead of string.
    return data.length === 66 ? hexToString(data, { size: 32 }) : '';
  }
}

function decodeUint(data: Hex | null): bigint | null {
  if (!data || data.length < 66) return null;
  return hexToBigInt(data.slice(0, 66) as Hex);
}

/** A burn address: coins sent there by mistake exist on practically every network. */
const COIN_HOLDER: Address = '0x000000000000000000000000000000000000dEaD';

export class ChainClient {
  readonly pool: RpcPool;
  readonly fees: FeeModel;
  #minBlock = 0n;
  #minBlockAt = 0;
  #hasMulticall: boolean | null = null;
  #holderHasCoins = true;
  #batchSize = CALLS_PER_BATCH;
  #batchSizeAt = 0;
  /** How long the wallets of a batch share one answer about the network itself, in ms. */
  readonly #shareMs: number;
  readonly #shared = new Map<string, { at: number; answer: Promise<unknown> }>();

  constructor(pool: RpcPool, fees: FeeModel = 'exact', shareMs = 700) {
    this.pool = pool;
    this.fees = fees;
    this.#shareMs = shareMs;
  }

  /**
   * Asks once for everyone who wants to know the same within a short time. Only for facts that do not depend on what
   * the app itself just did: never for a nonce, a balance or a receipt.
   */
  share<T>(key: string, maxAgeMs: number, ask: () => Promise<T>): Promise<T> {
    const known = this.#shared.get(key);
    if (known && performance.now() - known.at <= maxAgeMs) return known.answer as Promise<T>;
    const entry = { at: performance.now(), answer: ask() };
    this.#shared.set(key, entry);
    // A failure is not kept: the next one asks again.
    entry.answer.catch(() => {
      if (this.#shared.get(key) === entry) this.#shared.delete(key);
    });
    return entry.answer;
  }

  /** The newest block, perhaps a moment old. An old answer can only make the app wait longer for confirmations. */
  head(): Promise<bigint> {
    return this.share('head', this.#shareMs, () => this.blockNumber());
  }

  /** The gas price of the last seconds. */
  recentGasPrice(): Promise<bigint> {
    return this.share('gasPrice', this.#shareMs * 3, () => this.gasPrice());
  }

  /** Gas for a coin transfer to an address that many wallets send to, worked out by `ask`. */
  recentGasTo(to: Address, ask: () => Promise<bigint>): Promise<bigint> {
    return this.share(`gasTo:${to}`, this.#shareMs * 3, ask);
  }

  get chainId(): ChainId {
    return this.pool.chainId;
  }

  /** Remembers the newest block seen; later reads must not be older than it. */
  noteBlock(n: bigint): void {
    if (n <= this.#minBlock) return;
    this.#minBlock = n;
    this.#minBlockAt = performance.now();
  }

  async blockNumber(): Promise<bigint> {
    return BigInt((await this.pool.request('eth_blockNumber')) as string);
  }

  async gasPrice(): Promise<bigint> {
    return BigInt((await this.pool.request('eth_gasPrice')) as string);
  }

  /**
   * Reads state at a block that is not older than the latest receipt. Public RPCs are usually clusters
   * of nodes a few blocks apart, so reading "latest" right after a transaction can return an old balance.
   */
  async #readFresh<T>(read: (tag: Hex | 'latest') => Promise<T>, { bulk = false, signal }: ReadOptions = {}): Promise<T> {
    if (this.#minBlock === 0n || (bulk && performance.now() - this.#minBlockAt > SETTLED_AFTER)) return read('latest');
    let lastError: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        // Never older than the last receipt, whatever the shared answer says.
        const head = await (attempt === 0 ? this.head() : this.blockNumber());
        const at = head > this.#minBlock ? head : this.#minBlock;
        return await read(hex(at));
      } catch (err) {
        if (!(err instanceof RpcUnavailableError) || this.pool.aborted || signal?.aborted) throw err;
        lastError = err;
        await sleep(400 * (attempt + 1));
      }
    }
    throw lastError;
  }

  nativeBalance(address: Address): Promise<bigint> {
    return this.#coin(address, {});
  }

  #coin(wallet: Address, { bulk = false, signal }: ReadOptions): Promise<bigint> {
    const ask = async (tag: Hex | 'latest'): Promise<bigint> =>
      BigInt((await this.pool.request('eth_getBalance', [wallet, tag], { spread: bulk, signal })) as string);
    return this.#readFresh(ask, { bulk, signal });
  }

  tokenBalance(token: Address, wallet: Address): Promise<bigint> {
    return this.#readFresh(async (tag) => {
      const data = (await this.pool.request('eth_call', [{ to: token, data: balanceOfData(wallet) }, tag])) as Hex;
      const value = decodeUint(data);
      if (value === null) throw new Error('The contract did not return a valid balance');
      return value;
    });
  }

  async hasCode(address: Address): Promise<boolean> {
    return (await this.code(address)) !== '0x';
  }

  async code(address: Address): Promise<Hex> {
    return (await this.pool.request('eth_getCode', [address, 'latest'])) as Hex;
  }

  /**
   * The code of many wallets, cut after 23 bytes: '0x' for a normal wallet, or what it delegated to through EIP-7702.
   * null = this network cannot answer the question for many wallets at once.
   */
  async codes(wallets: Address[], signal?: AbortSignal): Promise<(Hex | null)[]> {
    const parts: Address[][] = [];
    for (let i = 0; i < wallets.length; i += CODES_PER_CALL) parts.push(wallets.slice(i, i + CODES_PER_CALL));
    const answers = await mapLimit(parts, this.pool.bulkWidth, async (part) => {
      const data = `0x${READ_CODES}${part.map((w) => w.slice(2)).join('')}`;
      let out = '';
      try {
        out = (await this.pool.request('eth_call', [{ data }, 'latest'], { spread: true, signal })) as Hex;
      } catch (err) {
        if (!(err instanceof RpcCallError)) throw err;
      }
      if (out.length !== '0x00'.length + part.length * CODE_CHARS) return part.map(() => null);
      return part.map((_, i): Hex => {
        const code = out.slice('0x00'.length + i * CODE_CHARS).slice(0, CODE_CHARS);
        return /^0+$/.test(code) ? '0x' : `0x${code}`;
      });
    });
    return answers.flat();
  }

  /** Next nonce as the network sees it, including transactions waiting in the mempool. */
  async nonce(address: Address): Promise<{ latest: number; pending: number }> {
    const [latest, pending] = await Promise.all([
      this.pool.request('eth_getTransactionCount', [address, 'latest']),
      this.pool.request('eth_getTransactionCount', [address, 'pending']),
    ]);
    return { latest: Number(latest), pending: Number(pending) };
  }

  /** No gasPrice is passed, so the node does not require the wallet to hold coins for the estimate. */
  async estimateGas(
    tx: { from: Address; to: Address; value?: bigint; data?: Hex },
    { override, bulk = false, balance = false, signal }: ReadOptions & { override?: Record<Address, { balance: string }> } = {},
  ): Promise<bigint> {
    const params: Record<string, string> = { from: tx.from, to: tx.to };
    if (tx.value !== undefined) params['value'] = hex(tx.value);
    if (tx.data) params['data'] = tx.data;
    const args = override ? [params, 'latest', override] : [params];
    return BigInt((await this.pool.request('eth_estimateGas', args, { spread: bulk, balance, signal })) as string);
  }

  /**
   * Gas the network needs right now to send coins to a normal wallet. It was 21,000 everywhere for years, but newer
   * rules of Ethereum charge far more when the wallet was never used before, and Arbitrum changes it all the time.
   */
  async plainTransferGas(to: Address): Promise<bigint> {
    // Sending 0 can be cheaper than sending something, so this asks for 1 wei from an address that owns coins.
    const tx = { from: COIN_HOLDER, to, value: 1n };
    if (this.#holderHasCoins) {
      try {
        return await this.estimateGas(tx);
      } catch (err) {
        if (!(err instanceof RpcCallError)) throw err;
        this.#holderHasCoins = false;
      }
    }
    try {
      return await this.estimateGas(tx, { override: { [COIN_HOLDER]: { balance: hex(10n ** 18n) } } });
    } catch (err) {
      if (!(err instanceof RpcCallError)) throw err;
      return this.estimateGas({ ...tx, value: 0n });
    }
  }

  /** Simulates the transfer. Old tokens may return `false` instead of reverting, so the return value is checked. */
  async simulateTransfer(token: Address, from: Address, to: Address, amount: bigint, { balance = false }: ReadOptions = {}): Promise<void> {
    const call = { from, to: token, data: transferData(to, amount) };
    const data = (await this.pool.request('eth_call', [call, 'latest'], { balance })) as Hex;
    if (data !== '0x' && decodeUint(data) === 0n) throw new Error('The token returned false in a test transfer');
  }

  async receipt(hash: Hash): Promise<Receipt | null> {
    return parseReceipt(await this.pool.request('eth_getTransactionReceipt', [hash], { balance: true }));
  }

  /** Asks every endpoint. Concludes only when at least 2 answer (or the only one configured does). */
  async receiptFromAll(hash: Hash): Promise<{ receipt: Receipt | null; conclusive: boolean }> {
    const { results, failures } = await this.pool.requestAll('eth_getTransactionReceipt', [hash]);
    const found = results.map(parseReceipt).find((r) => r !== null) ?? null;
    return { receipt: found, conclusive: results.length >= Math.min(2, results.length + failures) };
  }

  async isKnownTx(hash: Hash): Promise<boolean> {
    return (await this.pool.request('eth_getTransactionByHash', [hash])) !== null;
  }

  broadcast(raw: Hex): Promise<BroadcastResult> {
    return this.pool.broadcast(raw);
  }

  /** Reads many balances at once. A null element means the read failed (it must not be treated as 0). */
  async balances(queries: BalanceQuery[], options: ReadOptions = {}): Promise<(bigint | null)[]> {
    const run = newRun(options);
    const parts: BalanceQuery[][] = [];
    for (let i = 0; i < queries.length; i += CALLS_PER_BATCH) parts.push(queries.slice(i, i + CALLS_PER_BATCH));
    return (await mapLimit(parts, options.bulk ? this.pool.bulkWidth : 4, (part) => this.#balances(part, run))).flat();
  }

  /**
   * Reads the same assets of many wallets (null = the coin) and hands the answers over part by part, in any order.
   * Parts without an answer are asked for again at the end. Throws when wallets are left that could not be read; all
   * others were handed over before.
   */
  async scanBalances(
    wallets: Address[],
    assets: (Address | null)[],
    onPart: (part: BalancePart) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const run = newRun({ bulk: true, signal });
    const width = this.pool.bulkWidth;
    /** Parts to ask for again. */
    const again: { part: Address[]; last: boolean }[] = [];
    let next = 0;
    let failuresInARow = 0;
    /** Why going on makes no sense. */
    let failure: unknown = null;

    const size = (): number =>
      Math.max(1, Math.floor((this.#hasMulticall === false ? CALLS_WITHOUT_MULTICALL : this.#currentBatchSize()) / assets.length));
    const take = (): { part: Address[]; last: boolean } | undefined => {
      if (failure !== null || signal?.aborted) return undefined;
      if (next >= wallets.length) return again.shift();
      const part = wallets.slice(next, next + size());
      next += part.length;
      return { part, last: false };
    };
    const read = async (part: Address[], last: boolean): Promise<void> => {
      try {
        const values = await this.#balances(part.flatMap((wallet) => assets.map((token) => ({ wallet, token }))), run);
        onPart({ wallets: part, values });
        failuresInARow = 0;
        run.answeredAt = performance.now();
      } catch (err) {
        const waiting = err instanceof RpcUnavailableError && err.limited && performance.now() - run.answeredAt < LIMIT_PATIENCE;
        if (waiting && !this.pool.aborted) again.push({ part, last });
        else if (last || ++failuresInARow >= width || !(err instanceof RpcUnavailableError) || !(await this.#answers())) failure ??= err;
        else again.push({ part, last: true });
      }
    };

    this.#hasMulticall ??= await this.hasCode(MULTICALL3);
    await Promise.all(
      Array.from({ length: width }, async () => {
        for (let job = take(); job; job = take()) await read(job.part, job.last);
      }),
    );
    if (failure !== null && !signal?.aborted) throw failure;
  }

  /** Whether any RPC answers at all. */
  async #answers(): Promise<boolean> {
    if (this.pool.aborted) return false;
    return this.blockNumber().then(
      () => true,
      () => false,
    );
  }

  async #balances(queries: BalanceQuery[], run: Run): Promise<(bigint | null)[]> {
    const values = (await this.#read(queries.map(balanceCall), run)).map(decodeUint);
    // The coin can always be read without Multicall3.
    const missing = queries.flatMap((q, i) => (q.token === null && values[i] === null ? [i] : []));
    let answered = missing.length < values.length && values.some((v) => v !== null);
    let failure: unknown = null;
    await mapLimit(missing, 5, async (i) => {
      if (failure !== null && !answered) return;
      try {
        values[i] = await this.#coin((queries[i] as BalanceQuery).wallet, run);
        answered = true;
      } catch (err) {
        if (err instanceof RpcUnavailableError) failure = err;
      }
    });
    // Nothing at all came back: that is the RPC and not the wallets.
    if (failure !== null && !answered) throw failure;
    return values;
  }

  /** Returns null for an address that does not answer like a token: it must know its decimals and the balance of a wallet. */
  async tokenMetadata(addresses: Address[]): Promise<(TokenMetadata | null)[]> {
    const questions = [
      ...(['name', 'symbol', 'decimals'] as const).map((functionName) => encodeFunctionData({ abi: erc20Abi, functionName })),
      balanceOfData(COIN_HOLDER),
    ];
    const results = await this.#read(addresses.flatMap((to) => questions.map((data) => ({ to, data }))), newRun({}));
    return addresses.map((address, i) => {
      const [rawName, rawSymbol, rawDecimals, balance] = results.slice(i * questions.length, (i + 1) * questions.length);
      const decimals = decodeUint(rawDecimals ?? null);
      if (decimals === null || decimals > 77n || decodeUint(balance ?? null) === null) return null;
      const name = cleanText(decodeText(rawName ?? '0x'), 80);
      const symbol = cleanText(decodeText(rawSymbol ?? '0x'), 32);
      return {
        address: getAddress(address),
        name: name || 'Unnamed',
        symbol: symbol || '???',
        decimals: Number(decimals),
      };
    });
  }

  /** Answers in the order of the calls. null = the call failed. */
  async #read(calls: RawCall[], run: Run): Promise<(Hex | null)[]> {
    this.#hasMulticall ??= await this.hasCode(MULTICALL3);
    if (!this.#hasMulticall) return this.#individually(calls, run);
    const size = this.#currentBatchSize();
    const out: (Hex | null)[] = [];
    for (let i = 0; i < calls.length; i += size) out.push(...(await this.#aggregate(calls.slice(i, i + size), run)).answers);
    return out;
  }

  #currentBatchSize(): number {
    if (performance.now() - this.#batchSizeAt > SIZE_MEMORY) this.#batchSize = CALLS_PER_BATCH;
    return this.#batchSize;
  }

  /**
   * Sends the calls in one request. If that fails, it is split in halves: this isolates a malicious token that breaks
   * every batch it is part of, and finds a size that the RPC accepts. `whole` = one request was enough.
   */
  async #aggregate(all: RawCall[], run: Run): Promise<{ answers: (Hex | null)[]; whole: boolean }> {
    const calls = all.filter((c) => !isBroken(run, c.to));
    if (calls.length < all.length) {
      const { answers } = calls.length > 0 ? await this.#aggregate(calls, run) : { answers: [] };
      let next = 0;
      return { answers: all.map((c) => (c === calls[next] ? (answers[next++] ?? null) : null)), whole: false };
    }
    try {
      const raw = await this.#readFresh(
        (tag) =>
          this.pool.request(
            'eth_call',
            [
              {
                to: MULTICALL3,
                gas: hex(MULTICALL_GAS),
                data: encodeFunctionData({
                  abi: multicallAbi,
                  functionName: 'aggregate3',
                  args: [calls.map((c) => ({ target: c.to, allowFailure: true, callData: c.data }))],
                }),
              },
              tag,
            ],
            { spread: run.bulk ?? false, heavy: calls.length > SMALLEST_BATCH, signal: run.signal },
          ),
        run,
      );
      run.answeredAt = performance.now();
      const decoded = decodeFunctionResult({ abi: multicallAbi, functionName: 'aggregate3', data: raw as Hex });
      decoded.forEach(({ success }, i) => {
        const conduct = conductOf(run, (calls[i] as RawCall).to);
        if (success) conduct.worked = true;
        else conduct.failed++;
      });
      return { answers: decoded.map((r) => (r.success ? r.returnData : null)), whole: true };
    } catch (err) {
      if (err instanceof RpcUnavailableError) {
        const waiting = err.limited && performance.now() - run.answeredAt < SAME_SIZE_PATIENCE;
        if (waiting || calls.length <= SMALLEST_BATCH || this.pool.aborted || run.signal?.aborted) throw err;
        // Too much for every RPC, or no RPC at all? A tiny question tells the difference: it throws in the second case.
        await this.blockNumber();
      } else if (calls.length === 1) {
        conductOf(run, (calls[0] as RawCall).to).alone++;
        return { answers: [null], whole: false };
      }
      const mid = Math.ceil(calls.length / 2);
      const left = await this.#aggregate(calls.slice(0, mid), run);
      const right = await this.#aggregate(calls.slice(mid), run);
      if (left.whole && right.whole && mid < this.#batchSize) {
        this.#batchSize = Math.max(SMALLEST_BATCH, mid);
        this.#batchSizeAt = performance.now();
      }
      return { answers: [...left.answers, ...right.answers], whole: false };
    }
  }

  async #individually(calls: RawCall[], run: Run): Promise<(Hex | null)[]> {
    const options = { spread: run.bulk ?? false, signal: run.signal };
    return mapLimit(calls, 5, async (c) => {
      // Only Multicall3 can answer the first. The coin is read directly afterwards.
      if (c.isCoin || isBroken(run, c.to)) return null;
      const conduct = conductOf(run, c.to);
      try {
        const answer = await this.#readFresh(async (tag) => (await this.pool.request('eth_call', [{ to: c.to, data: c.data }, tag], options)) as Hex, run);
        conduct.worked = true;
        return answer;
      } catch (err) {
        if (err instanceof RpcUnavailableError) throw err;
        conduct.failed++;
        return null;
      }
    });
  }
}

function parseReceipt(raw: unknown): Receipt | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as {
    status: string;
    blockNumber: string;
    gasUsed: string;
    effectiveGasPrice?: string;
    l1Fee?: string;
    operatorFeeScalar?: string;
    operatorFeeConstant?: string;
    daFootprintGasScalar?: string;
    logs?: { address: string; topics: string[]; data: Hex }[];
  };
  if (!r.blockNumber) return null;
  const gasUsed = BigInt(r.gasUsed);
  // The operator fee of the OP Stack changed its unit in the same upgrade that added daFootprintGasScalar.
  const perGas = gasUsed * BigInt(r.operatorFeeScalar ?? '0x0');
  const operatorFee = (r.daFootprintGasScalar ? perGas * 100n : perGas / 1_000_000n) + BigInt(r.operatorFeeConstant ?? '0x0');
  return {
    status: BigInt(r.status) === 1n ? 'success' : 'reverted',
    blockNumber: BigInt(r.blockNumber),
    gasUsed,
    effectiveGasPrice: BigInt(r.effectiveGasPrice ?? '0x0'),
    extraFee: BigInt(r.l1Fee ?? '0x0') + operatorFee,
    logs: r.logs ?? [],
  };
}

/** Total received by `to` according to the Transfer logs; differs from `amount` for fee-on-transfer tokens. */
export function receivedFromLogs(receipt: Receipt, token: Address, from: Address, to: Address): bigint {
  const topic = (a: string): string => `0x${a.slice(2).toLowerCase().padStart(64, '0')}`;
  let total = 0n;
  for (const l of receipt.logs) {
    if (
      l.address.toLowerCase() === token.toLowerCase() &&
      l.topics.length === 3 &&
      l.topics[0]?.toLowerCase() === TRANSFER_TOPIC &&
      l.topics[1]?.toLowerCase() === topic(from) &&
      l.topics[2]?.toLowerCase() === topic(to)
    ) {
      total += decodeUint(l.data) ?? 0n;
    }
  }
  return total;
}

/** Turns a node error into a readable sentence, keeping the revert reason if there is one. */
export function explainChainError(err: unknown, coin: string): string {
  const raw = errorMessage(err);
  if (err instanceof RpcCallError && err.data?.startsWith('0x08c379a0')) {
    try {
      const reason = decodeFunctionResult({
        abi: parseAbi(['function f() returns (string)']),
        functionName: 'f',
        data: `0x${err.data.slice(10)}`,
      });
      return `The contract refused: ${cleanText(reason, 160)}`;
    } catch {
      // The revert data is not a standard Error(string): use the original message below.
    }
  }
  if (INSUFFICIENT_RE.test(raw)) return `The wallet does not have enough ${coin} for gas`;
  if (/revert/i.test(raw)) return `The contract refused the transaction: ${cleanText(raw, 200)}`;
  return cleanText(raw, 240);
}
