/**
 * Types shared by the backend and the frontend.
 * On-chain amounts are always passed as integer STRINGS (smallest unit / wei), never as number,
 * to avoid floating point errors.
 *
 * Fields with "bnb" in their name hold the native coin of whichever network they belong to: the code this app grew from
 * worked on BNB Smart Chain only.
 */

export type Address = `0x${string}`;
export type Hash = `0x${string}`;

/** EVM chain ID, for example 1 = Ethereum, 56 = BNB Smart Chain. 31337 = local simulated chain (only with LOCAL_RPC_URL). */
export type ChainId = number;

export interface NetworkInfo {
  chainId: ChainId;
  name: string;
  nativeSymbol: string;
  explorer: string | null;
  isTest: boolean;
  /** Added by the user. */
  custom: boolean;
  /** The exact fee is known only once a transaction is in a block, so a sweep leaves a tiny amount behind. */
  leavesDust: boolean;
}

/** An entry of the catalogue of public networks that comes with the app. */
export interface KnownNetwork {
  chainId: ChainId;
  name: string;
  nativeSymbol: string;
  rpcUrl: string;
  explorer: string | null;
  isTest: boolean;
}

/** What the app found out about a network from its RPC, before the user adds it. */
export interface NetworkCandidate {
  chainId: ChainId;
  known: KnownNetwork | null;
  /** Name of the network when it is already in the list. */
  offeredAs: string | null;
  gasPrice: string;
  leavesDust: boolean;
}

export interface VaultStatus {
  /** Whether an encrypted vault exists on disk. */
  encrypted: boolean;
  /** The encrypted vault is locked (password needed). Always false in a temporary session. */
  locked: boolean;
  /** Number of private keys currently in RAM. */
  keysInMemory: number;
  autoLockAt: number | null;
  unlockBlockedUntil: number | null;
}

export interface WalletRow {
  index: number;
  address: Address;
  label: string;
  hasKey: boolean;
  isMaster: boolean;
  bnb: string | null;
  /** USD in millionths (1 USD = 1_000_000). null = no price data. */
  usdMicros: string | null;
  tokenCount: number;
  updatedAt: number | null;
  scanError: string | null;
}

export type WalletSort = 'index' | 'bnb' | 'usd' | 'tokens';

/** Which wallets of the list to show. There can be tens of thousands, so the server does the searching and sorting. */
export interface WalletQuery {
  /** Part of an address or a label. */
  search?: string | undefined;
  /** Only wallets that hold this asset. 'native' = the network's own coin. */
  holds?: Asset | undefined;
  /** Only wallets whose balances could not be read completely, or were never read. */
  unread?: boolean | undefined;
}

/** The network's own coin or the contract of a token. */
export type Asset = 'native' | Address;

/** Which part of a long list to send. */
export interface PageOf {
  limit: number;
  offset: number;
}

export interface WalletPageQuery extends WalletQuery, PageOf {
  sort: WalletSort;
  desc: boolean;
}

export interface HoldingQuery extends PageOf {
  /** Default: every asset, wallet by wallet. */
  asset?: Asset | undefined;
  /** The hidden tokens instead of the coin and the visible ones. */
  hidden?: boolean | undefined;
  search?: string | undefined;
}

/** One wallet in the lists where source wallets are picked. */
export interface AssetWallet {
  address: Address;
  label: string;
  balance: string;
  hasKey: boolean;
  isMaster: boolean;
}

/** A token on the list: built in, or typed in by the user. Nothing else is ever scanned. */
export interface TokenInfo {
  chainId: ChainId;
  address: Address;
  name: string;
  symbol: string;
  decimals: number;
  /** Kept in the list, but not scanned and not counted. */
  hidden: boolean;
  suspicious: boolean;
  priceUsd: string | null;
  priceSource: string | null;
  priceUpdatedAt: number | null;
}

/** One asset in one wallet. */
export interface Holding {
  wallet: Address;
  label: string;
  asset: Asset;
  balance: string;
  usdMicros: string | null;
  updatedAt: number;
}

export interface PortfolioToken extends TokenInfo {
  total: string;
  totalUsdMicros: string | null;
  /** Wallets with more than 0 of it. */
  holderCount: number;
}

export interface Portfolio {
  chainId: ChainId;
  nativePriceUsd: string | null;
  nativeTotal: string;
  nativeUsdMicros: string | null;
  nativeHolderCount: number;
  tokens: PortfolioToken[];
}

/** Result of adding token contracts, one per line. */
export interface AddTokensResult {
  added: TokenInfo[];
  /** Contracts that were already on the list. */
  known: TokenInfo[];
  /** Line numbers instead of the text itself: somebody may paste a private key here by mistake. */
  errors: ImportLineError[];
}

export interface ScanState {
  chainId: ChainId | null;
  running: boolean;
  phase: string;
  /** Wallets. */
  done: number;
  total: number;
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  warnings: string[];
}

export type JobKind = 'transfer' | 'sweep';
export type TransferMode = 'max' | 'fixed' | 'threshold';
export type JobStatus =
  | 'draft'
  | 'running'
  | 'completed'
  | 'partial'
  | 'cancelled'
  | 'interrupted';

export type StepState =
  | 'pending'
  | 'running'
  | 'success'
  | 'failed'
  | 'skipped'
  /** The nonce was used but no receipt was found: the user must check before trying again. */
  | 'unknown';

export type ItemStatus =
  | 'ready'
  | 'ineligible'
  | 'queued'
  | 'processing'
  | 'pending'
  | 'completed'
  | 'failed'
  | 'skipped'
  | 'cancelled'
  | 'review';

export type TxPurpose = 'fund' | 'transfer' | 'sweep';
export type TxStatus =
  /** Signed and saved, not necessarily broadcast. */
  | 'signed'
  /** Broadcast, waiting for the receipt. */
  | 'pending'
  | 'success'
  | 'reverted'
  /** Refused by the nodes, never entered a mempool. */
  | 'rejected'
  /** Another transaction took the nonce. */
  | 'dropped';

export interface JobItem {
  id: number;
  wallet: Address;
  label: string;
  status: ItemStatus;
  reason: string | null;
  warning: string | null;
  tokenBalance: string | null;
  amount: string | null;
  currentBnb: string | null;
  requiredBnb: string | null;
  fundingBnb: string | null;
  estimatedFee: string | null;
  gasLimit: string | null;
  fundState: StepState;
  transferState: StepState;
  sweepState: StepState;
  fundError: string | null;
  transferError: string | null;
  sweepError: string | null;
  sweepNote: string | null;
  receivedAmount: string | null;
  sweptBnb: string | null;
  residualBnb: string | null;
  txs: TxRow[];
}

export interface JobTotals {
  items: number;
  eligible: number;
  ineligible: number;
  completed: number;
  failed: number;
  skipped: number;
  cancelled: number;
  inProgress: number;
  pending: number;
  /** Ineligible, or eligible with a warning. */
  withIssues: number;
  /** Failed or cancelled wallets that can run again. */
  retryable: number;
  /** Wallets that still wait for their turn or for a result. */
  unfinished: number;
  /** Among the retryable ones: the token has left, only the sweep is missing. */
  unswept: number;
  /** Among the retryable ones: funded with gas, but the token has not left. */
  stranded: number;
}

/** Which wallets of a batch to show. */
export type JobItemFilter = 'all' | 'eligible' | 'issues' | 'failed' | 'active' | 'done';

export interface JobItemQuery extends PageOf {
  filter: JobItemFilter;
  /** Part of an address or a label. */
  search?: string | undefined;
}

export interface FundingSummary {
  masterAddress: Address | null;
  masterBalance: string | null;
  masterReserve: string;
  totalFunding: string;
  totalEstimatedGas: string;
  /** Expected balance of the Master Gas Wallet right after funding, before the sweep. */
  masterAfterFunding: string | null;
  /** Expected balance of the Master Gas Wallet after the leftover coins are swept. */
  masterAfterSweep: string | null;
  walletsShortOfMaster: number;
  gasPrice: string;
}

export interface Job {
  id: string;
  chainId: ChainId;
  kind: JobKind;
  status: JobStatus;
  token: Pick<TokenInfo, 'address' | 'symbol' | 'name' | 'decimals'> | null;
  destination: Address;
  mode: TransferMode;
  fixedAmount: string | null;
  minBalance: string | null;
  autoFund: boolean;
  autoSweep: boolean;
  concurrency: number;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  totalAmount: string;
  /** What has reached the destination so far. */
  movedAmount: string;
  funding: FundingSummary | null;
  warnings: string[];
  totals: JobTotals;
  actualGasFee: string;
}

/** How far the preview is that is being worked out. With tens of thousands of wallets this takes a while. */
export interface PlanProgress {
  /** First the balances of all wallets, then the checks that need a request for each wallet. */
  phase: 'balances' | 'checks';
  done: number;
  total: number;
}

export interface TxRow {
  id: number;
  jobId: string | null;
  itemId: number | null;
  purpose: TxPurpose;
  chainId: ChainId;
  from: Address;
  to: Address;
  token: Address | null;
  tokenSymbol: string | null;
  tokenDecimals: number | null;
  amount: string;
  nonce: number;
  gasLimit: string;
  gasPrice: string;
  gasUsed: string | null;
  fee: string | null;
  hash: Hash;
  status: TxStatus;
  error: string | null;
  blockNumber: string | null;
  createdAt: number;
  updatedAt: number;
  explorerUrl: string | null;
}

export interface GasSettings {
  /** % of the gas price returned by the network (100 = unchanged). */
  priceMultiplierPct: number;
  minGasPriceGwei: string;
  maxGasPriceGwei: string;
  /** % added to the estimated gas limit. */
  limitBufferPct: number;
  /** % buffer added to the coins funded to source wallets. */
  safetyBufferPct: number;
  masterReserveBnb: string;
  autoFund: boolean;
  autoSweep: boolean;
  sweepOnFailure: boolean;
}

export interface Settings {
  activeChainId: ChainId;
  gas: GasSettings;
  batch: {
    concurrency: number;
    confirmations: number;
    receiptTimeoutSec: number;
  };
  rpc: {
    requestsPerSecond: number;
    timeoutMs: number;
    useDefaultRpcs: boolean;
  };
  refresh: {
    /** 0 = off. */
    autoRefreshSec: number;
  };
  security: {
    autoLockMinutes: number;
  };
}

export interface RpcEndpointStatus {
  /** Host only. The path and query are not shown because they may contain an API key. */
  label: string;
  custom: boolean;
  healthy: boolean;
  latencyMs: number | null;
  blockNumber: string | null;
  error: string | null;
}

export interface NetworkStatus {
  connected: boolean;
  blockNumber: string | null;
  gasPrice: string | null;
  checkedAt: number | null;
  endpoints: RpcEndpointStatus[];
}

export interface SecretStatus {
  customRpcCount: number;
  customRpcSource: 'vault' | 'memory' | 'env' | null;
}

export interface MasterWallet {
  address: Address;
  hasKey: boolean;
  bnb: string | null;
  updatedAt: number | null;
}

export interface AppState {
  version: string;
  /** Whether the user may add networks and RPCs of their own. Off in the web version until the user allows it. */
  ownNetworks: boolean;
  networks: NetworkInfo[];
  network: NetworkInfo;
  networkStatus: NetworkStatus;
  vault: VaultStatus;
  settings: Settings;
  secrets: SecretStatus;
  master: MasterWallet | null;
  scan: ScanState;
  activeJobId: string | null;
  interruptedJobIds: string[];
  dashboard: {
    walletCount: number;
    totalBnb: string;
    bnbPriceUsd: string | null;
    bnbUsdMicros: string | null;
    tokenUsdMicros: string | null;
    tokenTypes: number;
    /** Wallets whose balances could not be read completely, or were never read. */
    unreadWallets: number;
    /** Wallets without a private key in memory. */
    keylessWallets: number;
    pendingTxs: number;
    failedTxs: number;
  };
}

export interface ImportLineError {
  line: number;
  message: string;
}

export interface ImportResult {
  dryRun: boolean;
  added: number;
  /** The wallet was already listed but its key had been removed from RAM; the key is loaded again. */
  reattached: number;
  duplicates: number;
  /** The first addresses in the order of the file, to compare with the user's own list. */
  sample: Address[];
  errorCount: number;
  /** The first lines that could not be imported. */
  errors: ImportLineError[];
  persisted: boolean;
}

export interface Paged<T> {
  rows: T[];
  total: number;
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}
