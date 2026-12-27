import type {
  AddTokensResult,
  Address,
  AppState,
  Asset,
  AssetWallet,
  ChainId,
  Holding,
  HoldingQuery,
  ImportResult,
  Job,
  JobItem,
  JobItemQuery,
  KnownNetwork,
  NetworkCandidate,
  NetworkInfo,
  NetworkStatus,
  Paged,
  PageOf,
  PlanProgress,
  Portfolio,
  Settings,
  TokenInfo,
  TransferMode,
  TxPurpose,
  TxRow,
  TxStatus,
  WalletPageQuery,
  WalletQuery,
  WalletRow,
} from '../../../shared/types.ts';
import { send } from './backend.ts';
import { ApiError } from './errors.ts';
import { getLang, setCoin } from './i18n.ts';

/** Values that are not set, or an empty search, are left out. */
function withQuery(path: string, query: object): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') params.set(key, String(value));
  return params.size > 0 ? `${path}?${params}` : path;
}

const get = async <T>(path: string, query: object = {}): Promise<T> =>
  (await send('GET', withQuery(path, query), undefined)).json() as Promise<T>;
const post = async <T = { ok: true }>(path: string, body: unknown = {}): Promise<T> =>
  (await send('POST', path, body)).json() as Promise<T>;
const put = async <T = { ok: true }>(path: string, body: unknown): Promise<T> =>
  (await send('PUT', path, body)).json() as Promise<T>;

/** Account 1 is the first wallet of the phrase. */
export interface PhraseWallet {
  phrase: string;
  account: number;
}

export interface TransferForm {
  token: Asset;
  sources: Address[];
  destination: string;
  mode: TransferMode;
  fixedAmount: string | null;
  minBalance: string | null;
  autoFund: boolean;
  autoSweep: boolean;
  concurrency: number;
}

export interface NewNetwork {
  rpcUrl: string;
  name: string;
  nativeSymbol: string;
  explorer: string | null;
  isTest: boolean;
}

export interface TxQuery extends PageOf {
  purpose?: TxPurpose | undefined;
  status?: TxStatus | undefined;
  search?: string | undefined;
}

const addTokens = (contracts: string[]): Promise<AddTokensResult> => post('/api/tokens', { contracts });

export const api = {
  state: async () => {
    const state = await get<AppState>('/api/state');
    setCoin(state.network.nativeSymbol);
    return state;
  },
  activity: () => post('/api/activity'),

  unlock: (password: string) => post<{ keys: number }>('/api/vault/unlock', { password }),
  lock: (force: boolean) => post('/api/vault/lock', { force }),
  enableVault: (password: string) => post('/api/vault/enable', { password }),
  changePassword: (current: string, next: string) => post('/api/vault/change-password', { current, next }),
  disableVault: (password: string) => post('/api/vault/disable', { password }),
  destroyVault: () => post('/api/vault/destroy', { confirm: 'DELETE VAULT' }),

  wallets: (query: WalletPageQuery) => get<Paged<WalletRow>>('/api/wallets', query),
  walletAddresses: (query: WalletQuery) => get<Address[]>('/api/wallets/addresses', query),
  assetWallets: (asset: Asset) => get<AssetWallet[]>('/api/wallets/balances', { asset }),
  countHolding: (addresses: Address[]) => post<{ count: number }>('/api/wallets/holding', { addresses }),
  /** With `accounts` the text holds seed phrases, and this many wallets are taken from each one. */
  importWallets: (text: string, dryRun: boolean, accounts?: number) => post<ImportResult>('/api/wallets/import', { text, dryRun, accounts }),
  deleteWallets: (addresses: Address[]) => post('/api/wallets/delete', { addresses }),
  setLabel: (address: Address, label: string) => post('/api/wallets/label', { address, label }),

  portfolio: () => get<Portfolio>('/api/portfolio'),
  holdings: (query: HoldingQuery) => get<Paged<Holding>>('/api/holdings', query),
  addTokens,
  /** One contract. It may be on the list already. */
  addToken: async (contract: string): Promise<TokenInfo> => {
    const { added, known, errors } = await addTokens([contract]);
    const token = added[0] ?? known[0];
    if (!token) throw new ApiError('NOT_TOKEN', errors[0]?.message ?? 'Invalid contract address');
    return token;
  },
  hideToken: (address: Address, hidden: boolean) => post('/api/tokens/hide', { address, hidden }),
  deleteTokens: (addresses: Address[]) => post('/api/tokens/delete', { addresses }),
  scan: (target: { wallets?: Address[]; unread?: boolean } = {}) => post('/api/scan', target),
  stopScan: () => post('/api/scan/stop'),

  /** The address of one wallet of a seed phrase. Nothing is saved. */
  checkMaster: (input: PhraseWallet) => post<{ address: Address }>('/api/master/check', input),
  setMaster: (input: { privateKey: string } | PhraseWallet | { address: Address }) => post<{ address: Address }>('/api/master', input),
  clearMaster: () => post('/api/master/clear'),

  jobs: () => get<Job[]>('/api/jobs'),
  job: (id: string) => get<Job>(`/api/jobs/${id}`),
  jobItems: (id: string, query: JobItemQuery) => get<Paged<JobItem>>(`/api/jobs/${id}/items`, query),
  planTransfer: (form: TransferForm) => post<Job>('/api/jobs/transfer', form),
  planSweep: (sources: Address[]) => post<Job>('/api/jobs/sweep', { sources }),
  previewProgress: async () => (await get<{ progress: PlanProgress | null }>('/api/preview')).progress,
  stopPreview: () => post('/api/preview/stop'),
  execute: (id: string, confirmDestination: string) => post<Job>(`/api/jobs/${id}/execute`, { confirmDestination }),
  cancel: (id: string) => post(`/api/jobs/${id}/cancel`),
  resume: (id: string) => post(`/api/jobs/${id}/resume`),
  /** null = every wallet that failed or was cancelled. */
  retry: (id: string, itemIds: number[] | null, acknowledgeReview: boolean) =>
    post(`/api/jobs/${id}/retry`, { itemIds, acknowledgeReview }),

  txs: (query: TxQuery) => get<Paged<TxRow>>('/api/txs', query),

  selectNetwork: (chainId: ChainId) => post('/api/networks/select', { chainId }),
  searchNetworks: (q: string) => get<KnownNetwork[]>('/api/networks/known', { q }),
  detectNetwork: (rpcUrl: string) => post<NetworkCandidate>('/api/networks/detect', { rpcUrl }),
  addNetwork: (n: NewNetwork) => post<NetworkInfo>('/api/networks', n),
  deleteNetwork: (chainId: ChainId) => post('/api/networks/delete', { chainId }),

  saveSettings: (s: Settings) => put<Settings>('/api/settings', s),
  saveRpcs: (urls: string[]) => put('/api/settings/rpcs', { urls }),
  probe: () => post<NetworkStatus>('/api/network/probe'),
};

export type ExportKind = 'wallets.csv' | 'portfolio.csv' | 'portfolio.xlsx' | 'transactions.csv';

export async function downloadExport(kind: ExportKind): Promise<void> {
  const blob = await (await send('GET', `/api/export/${kind}${getLang() === 'vi' ? '?lang=vi' : ''}`, undefined)).blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = kind;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
