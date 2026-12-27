import { ArrowLeftRight, ChevronDown, ChevronRight, Coins, Eye, EyeOff, FileSpreadsheet, FileText, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';
import type { AddTokensResult, Asset, Portfolio, PortfolioToken } from '../../../shared/types.ts';
import { assetName, HoldingsTable } from '../components/HoldingsTable.tsx';
import { UnreadNotice } from '../components/UnreadNotice.tsx';
import { AddressText, Button, Dialog, Empty, Field, IconButton, Loading, Notice, PageHeader, Panel, TableFrame, Tabs, Tag, TextInput, usePaged } from '../components/ui.tsx';
import { api, downloadExport } from '../lib/api.ts';
import { ago, bnb, count, exactUnits, price, shortUnits, usd } from '../lib/format.ts';
import { navigate, useAction, usePortfolio, useReadyState, useRoute, useScanInterval } from '../lib/hooks.ts';
import { coin, rich, say, tokenName, tr } from '../lib/i18n.ts';

/** The same limit as on the server. Every token is one more balance to read for each wallet. */
const MAX_TOKENS = 200;

function AddTokensDialog({ onClose }: { onClose: () => void }) {
  const { network } = useReadyState();
  const { busy, run } = useAction();
  const [text, setText] = useState('');
  const [result, setResult] = useState<AddTokensResult | null>(null);
  const contracts = text.split(/[\s,;]+/).filter(Boolean);

  const submit = async (): Promise<void> => {
    const r = await run(() => api.addTokens(contracts));
    if (!r) return;
    // Only what could not be added stays in the field, one per line, so the errors are numbered again.
    setText(r.errors.map((e) => contracts[e.line - 1]).join('\n'));
    setResult({ ...r, errors: r.errors.map((e, i) => ({ ...e, line: i + 1 })) });
  };
  return (
    <Dialog
      title={tr('Add tokens')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{tr('Close')}</Button>
          <Button tone="primary" busy={busy} disabled={contracts.length === 0 || contracts.length > MAX_TOKENS} onClick={() => void submit()}>
            {contracts.length === 0 ? tr('Add tokens') : tr('Add {0} {0|token|tokens}', contracts.length)}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field
          label={tr('Contract addresses')}
          hint={tr('One per line, {0} per network at most. Name, symbol and decimals are read from {1}, and then the balance of every wallet.', MAX_TOKENS, say(network.name))}
          error={contracts.length > MAX_TOKENS ? tr('{0} contracts are too many', count(contracts.length)) : null}
        >
          {(id) => (
            <textarea
              id={id}
              rows={6}
              placeholder={'0x…\n0x…'}
              spellCheck={false}
              autoComplete="off"
              className="field resize-y font-mono text-[13px]"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setResult(null);
              }}
            />
          )}
        </Field>
        {result && result.added.length > 0 && (
          <Notice tone="good" title={tr('Added {0} {0|token|tokens}', result.added.length)}>
            {result.added.map((t) => t.symbol).join(', ')}
          </Notice>
        )}
        {result && result.known.length > 0 && <Notice tone="info">{tr('Already on the list: {0}', result.known.map((t) => t.symbol).join(', '))}</Notice>}
        {result && result.errors.length > 0 && (
          <Notice tone="warn" title={tr('{0} {0|contract|contracts} could not be added', result.errors.length)}>
            <ul className="max-h-40 overflow-auto">
              {result.errors.map((e) => (
                <li key={e.line}>
                  {tr('Line {0}', e.line)}: {say(e.message)}
                </li>
              ))}
            </ul>
          </Notice>
        )}
      </div>
    </Dialog>
  );
}

/** The wallets that hold one asset, as rows below it. */
function HolderRows({ asset, decimals }: { asset: Asset; decimals: number }) {
  const { data, pager } = usePaged({
    list: ['portfolio', 'holders', asset],
    size: 50,
    load: (page) => api.holdings({ asset, ...page }),
    interval: useScanInterval(),
  });
  return (
    <>
      {data?.rows.map((h) => (
        <tr key={h.wallet} className="bg-canvas/60">
          <td />
          <td colSpan={3}>
            <AddressText value={h.wallet} />
            <span className="ml-1 text-faint">{h.label}</span>
          </td>
          <td className="right">{exactUnits(h.balance, decimals)}</td>
          <td />
          <td className="right">{usd(h.usdMicros)}</td>
          <td className="right text-[13px] text-faint">{ago(h.updatedAt)}</td>
        </tr>
      ))}
      <tr className="bg-canvas/60">
        <td colSpan={8} className="p-0!">
          {data ? pager : <Loading />}
        </td>
      </tr>
    </>
  );
}

/** One line of the table: the network's own coin, or a token of the list. */
interface Line {
  asset: Asset;
  /** null = the coin. */
  token: PortfolioToken | null;
  total: string;
  usdMicros: string | null;
  priceUsd: string | null;
  holderCount: number;
}

function linesOf(data: Portfolio): Line[] {
  return [
    { asset: 'native', token: null, total: data.nativeTotal, usdMicros: data.nativeUsdMicros, priceUsd: data.nativePriceUsd, holderCount: data.nativeHolderCount },
    ...data.tokens.map((t): Line => ({ asset: t.address, token: t, total: t.total, usdMicros: t.totalUsdMicros, priceUsd: t.priceUsd, holderCount: t.holderCount })),
  ];
}

function ByToken({ data, lines, openAsset }: { data: Portfolio; lines: Line[]; openAsset: string | null }) {
  const { busy, run } = useAction();
  const [open, setOpen] = useState<string | null>(openAsset);
  return (
    <TableFrame>
      <table className="data-table">
        <thead>
          <tr>
            <th className="w-10" />
            <th>Token</th>
            <th>Contract address</th>
            <th className="right">{tr('Holders')}</th>
            <th className="right">{tr('Total balance')}</th>
            <th className="right">{tr('Price')}</th>
            <th className="right">{tr('USD value')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {lines.map(({ asset, token, total, usdMicros, priceUsd, holderCount }) => {
            const { symbol, name, decimals } = assetName(data, asset);
            const isOpen = open === asset;
            return (
              <Fragment key={asset}>
                <tr>
                  <td>
                    {holderCount > 0 && (
                      <IconButton
                        icon={isOpen ? ChevronDown : ChevronRight}
                        label={isOpen ? tr('Collapse') : tr('Show wallets holding it')}
                        aria-expanded={isOpen}
                        onClick={() => setOpen(isOpen ? null : asset)}
                      />
                    )}
                  </td>
                  <td>
                    <strong>{symbol}</strong> <span className="text-faint">{tokenName(name)}</span>{' '}
                    {token?.suspicious && <Tag title={tr('The name contains a link or a reward offer, which usually means a scam token')}>{tr('Suspicious')}</Tag>}
                  </td>
                  <td>{token ? <AddressText value={token.address} /> : <span className="text-faint">—</span>}</td>
                  <td className="right">{count(holderCount)}</td>
                  <td className="right" title={exactUnits(total, decimals)}>
                    {shortUnits(total, decimals)}
                  </td>
                  <td className="right" title={token?.priceSource ? tr('Source: {0}, {1}', token.priceSource, ago(token.priceUpdatedAt)) : undefined}>
                    {price(priceUsd)}
                  </td>
                  <td className="right">{usd(usdMicros)}</td>
                  <td className="right whitespace-nowrap">
                    {holderCount > 0 && !token?.hidden && (
                      <IconButton icon={ArrowLeftRight} label={tr('Transfer {0}', symbol)} onClick={() => navigate(`transfer?token=${asset}`)} />
                    )}
                    {token && (
                      <>
                        <IconButton
                          icon={token.hidden ? Eye : EyeOff}
                          label={token.hidden ? tr('Scan this token again') : tr('Hide, and do not scan it')}
                          disabled={busy}
                          onClick={() =>
                            void run(() => api.hideToken(token.address, !token.hidden), token.hidden ? tr('{0} is scanned again', symbol) : tr('{0} is hidden and is not scanned', symbol))
                          }
                        />
                        <IconButton icon={Trash2} label={tr('Remove from the list')} disabled={busy} onClick={() => void run(() => api.deleteTokens([token.address]), tr('Removed {0}', symbol))} />
                      </>
                    )}
                  </td>
                </tr>
                {isOpen && holderCount > 0 && <HolderRows asset={asset} decimals={decimals} />}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </TableFrame>
  );
}

export function PortfolioPage() {
  const { scan, dashboard, network } = useReadyState();
  const { data } = usePortfolio();
  const { query } = useRoute();
  const { busy, run } = useAction();
  const linked = query.get('token');
  const [view, setView] = useState<'token' | 'wallet'>('token');
  const [search, setSearch] = useState('');
  const [show, setShow] = useState<'all' | 'held' | 'hidden'>('all');
  const [adding, setAdding] = useState(false);

  const lines = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data ? linesOf(data) : []).filter(({ asset, token, holderCount }) => {
      if ((token?.hidden ?? false) !== (show === 'hidden') || (show === 'held' && holderCount === 0)) return false;
      return [token?.symbol ?? coin, token?.name ?? '', token ? asset : ''].some((s) => s.toLowerCase().includes(q));
    });
  }, [data, search, show]);

  if (!data) return <Loading />;
  const listed = data.tokens.filter((t) => !t.hidden).length;
  const nothing = (
    <Empty icon={Coins} title={tr('Nothing to show')}>
      {dashboard.walletCount === 0 ? tr('Import wallets first.') : search.trim() === '' ? tr('Scan the balances, or add tokens by contract address.') : tr('Nothing matches the search.')}
    </Empty>
  );
  return (
    <>
      <PageHeader title={tr('Token portfolio')}>
        <Button icon={RefreshCw} busy={busy || scan.running} disabled={dashboard.walletCount === 0} onClick={() => void run(() => api.scan())}>
          {tr('Scan balances')}
        </Button>
        <Button icon={FileText} onClick={() => void run(() => downloadExport('portfolio.csv'), tr('Exported portfolio.csv'))}>
          CSV
        </Button>
        <Button icon={FileSpreadsheet} onClick={() => void run(() => downloadExport('portfolio.xlsx'), tr('Exported portfolio.xlsx'))}>
          Excel
        </Button>
        <Button tone="primary" icon={Plus} onClick={() => setAdding(true)}>
          {tr('Add tokens')}
        </Button>
      </PageHeader>

      <p className="num mb-4 text-dim">
        {rich(
          '{0} in tokens and {1}{2} in {3} {3|wallet|wallets}',
          <strong className="text-ink">{usd(dashboard.tokenUsdMicros)}</strong>,
          <strong className="text-ink">{bnb(data.nativeTotal)} {coin}</strong>,
          data.nativeUsdMicros !== null && ` (${usd(data.nativeUsdMicros)})`,
          count(dashboard.walletCount),
        )}
        {network.isTest && `. ${tr('Test networks have no USD values.')}`}
        <span className="block text-[13px]">
          {listed === 0
            ? tr('Only {coin} is scanned. Add the contracts of the tokens you want to see.')
            : tr('A scan reads {coin} and the {0} {0|token|tokens} on your list, nothing else.', listed)}
        </span>
      </p>
      <div className="mb-4 space-y-2 empty:hidden">
        {scan.error && <Notice tone="bad" title={tr('The last scan failed')}>{say(scan.error)}</Notice>}
        <UnreadNotice />
        {scan.warnings.map((w) => (
          <Notice key={w} tone="info">
            {say(w)}
          </Notice>
        ))}
      </div>

      <Panel flush>
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
          <Tabs
            value={view}
            onChange={setView}
            options={[
              ['token', tr('By token')],
              ['wallet', tr('By wallet')],
            ]}
          />
          <TextInput className="max-w-80" placeholder={view === 'wallet' ? tr('Search wallet address, label or token') : tr('Search symbol, name or contract')} aria-label={tr('Search tokens')} value={search} onChange={(e) => setSearch(e.target.value)} />
          <select className="field max-w-60" aria-label={tr('Filter tokens')} value={view === 'wallet' && show === 'held' ? 'all' : show} onChange={(e) => setShow(e.target.value as typeof show)}>
            <option value="all">{tr('All scanned tokens')}</option>
            {view === 'token' && <option value="held">{tr('Only with a balance')}</option>}
            <option value="hidden">{tr('Hidden tokens')}</option>
          </select>
          {view === 'token' && <span className="num ml-auto text-dim">{tr('{0} {0|asset|assets}', lines.length)}</span>}
        </div>
        {view === 'wallet' ? (
          <HoldingsTable portfolio={data} query={{ search: search.trim(), hidden: show === 'hidden' }} empty={nothing} />
        ) : lines.length === 0 ? (
          nothing
        ) : (
          <ByToken key={linked ?? ''} data={data} lines={lines} openAsset={linked} />
        )}
      </Panel>
      {adding && <AddTokensDialog onClose={() => setAdding(false)} />}
    </>
  );
}
