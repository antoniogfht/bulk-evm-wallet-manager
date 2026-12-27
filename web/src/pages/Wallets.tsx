import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ClipboardList, Coins, Download, KeyRound, Pencil, Plus, RefreshCw, Trash2, Wallet } from 'lucide-react';
import { useId, useState } from 'react';
import type { Address, Asset, WalletQuery, WalletRow, WalletSort } from '../../../shared/types.ts';
import { HoldingsTable } from '../components/HoldingsTable.tsx';
import { ImportDialog } from '../components/ImportDialog.tsx';
import { UnreadNotice } from '../components/UnreadNotice.tsx';
import { AddressText, Button, copyText, Dialog, Empty, Field, IconButton, Loading, Notice, PageHeader, Panel, Status, TableFrame, Tag, TextInput, usePaged } from '../components/ui.tsx';
import { api, downloadExport } from '../lib/api.ts';
import { ago, bnb, count, exactUnits, shortUnits, usd } from '../lib/format.ts';
import { useAction, usePortfolio, useReadyState, useScanInterval } from '../lib/hooks.ts';
import { coin, say, tr } from '../lib/i18n.ts';

function WalletDialog({ wallet, onClose }: { wallet: WalletRow; onClose: () => void }) {
  const { data: portfolio } = usePortfolio();
  return (
    <Dialog title={wallet.label || tr('Wallet {0}', wallet.index)} wide onClose={onClose}>
      <AddressText value={wallet.address} full />
      <p className="num mt-2 mb-4 text-dim">
        {wallet.bnb === null ? tr('{coin} balance not read yet') : `${bnb(wallet.bnb, 8)} ${coin}`}, {tr('updated {0}', ago(wallet.updatedAt))}
      </p>
      {portfolio && (
        <HoldingsTable portfolio={portfolio} query={{ search: wallet.address }} oneWallet empty={<p className="py-6 text-center text-dim">{tr('This wallet holds no {coin} and none of the tokens on your list')}</p>} />
      )}
    </Dialog>
  );
}

function LabelDialog({ wallet, onClose }: { wallet: WalletRow; onClose: () => void }) {
  const { busy, run } = useAction();
  const [label, setLabel] = useState(wallet.label);
  const save = (): void =>
    void run(() => api.setLabel(wallet.address, label), tr('Label saved')).then((r) => {
      if (r) onClose();
    });
  return (
    <Dialog
      title={tr('Edit wallet label')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{tr('Close')}</Button>
          <Button tone="primary" busy={busy} onClick={save}>
            {tr('Save label')}
          </Button>
        </>
      }
    >
      <Field label={tr('Label')} hint={tr('Labels are saved only on this computer.')}>
        {(id) => (
          <TextInput id={id} maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
        )}
      </Field>
    </Dialog>
  );
}

function DeleteDialog({ addresses, onClose, onDone }: { addresses: Address[]; onClose: () => void; onDone: () => void }) {
  const { vault } = useReadyState();
  const { busy, run } = useAction();
  // The key must stay short: it is turned into text each time the dialog is drawn.
  const { data: holding } = useQuery({ queryKey: ['holding', useId()], queryFn: () => api.countHolding(addresses), gcTime: 0 });
  const total = count(addresses.length);
  return (
    <Dialog
      title={tr('Delete {0} {0|wallet|wallets}?', total)}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{tr('Keep')}</Button>
          <Button
            tone="danger"
            busy={busy || !holding}
            onClick={() =>
              void run(() => api.deleteWallets(addresses), tr('Deleted {0} {0|wallet|wallets}', total)).then((r) => {
                if (r) onDone();
              })
            }
          >
            {tr('Delete {0} {0|wallet|wallets}', total)}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p>{vault.encrypted
            ? tr('Addresses and private keys will be removed from the app, both in memory and in the encrypted vault.')
            : tr('Addresses and the private keys in memory will be removed from the app.')}{' '}
          {tr('Assets on the blockchain do not change.')}</p>
        <Notice tone="warn">
          {holding && holding.count > 0 && `${tr('{0} of these wallets still {0|holds|hold} assets.', count(holding.count))} `}
          {tr('Make sure you have a copy of the private keys somewhere else, because the app cannot restore them.')}
        </Notice>
      </div>
    </Dialog>
  );
}

/** What the select box offers besides the assets. */
const UNREAD = 'unread';

export function WalletsPage() {
  const { scan, vault, dashboard } = useReadyState();
  const { data: portfolio } = usePortfolio();
  const { busy, run } = useAction();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<{ key: WalletSort; desc: boolean }>({ key: 'index', desc: false });
  const [selected, setSelected] = useState<ReadonlySet<Address>>(new Set());
  /** The filter for which every wallet was selected at once, on all pages. */
  const [allOf, setAllOf] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ kind: 'import' } | { kind: 'delete'; addresses: Address[] } | { kind: 'label' | 'holdings'; wallet: WalletRow } | null>(null);

  const query: WalletQuery = {
    search: search.trim(),
    ...(filter === UNREAD ? { unread: true } : filter ? { holds: filter as Asset } : {}),
  };
  const { data, pager } = usePaged({
    list: ['wallets', 'page', query, sort],
    size: 100,
    load: (page) => api.wallets({ ...query, sort: sort.key, desc: sort.desc, ...page }),
    interval: useScanInterval(),
  });
  if (!data) return <Loading />;

  const { walletCount, unreadWallets, keylessWallets } = dashboard;
  const held = portfolio?.tokens.filter((t) => !t.hidden && t.holderCount > 0) ?? [];
  const list = JSON.stringify([query, data.total]);
  const allSelected = data.total > 0 && (data.rows.length === data.total ? data.rows.every((w) => selected.has(w.address)) : allOf === list);
  const close = (): void => setDialog(null);
  const toggle = (address: Address): void => {
    const next = new Set(selected);
    if (!next.delete(address)) next.add(address);
    setSelected(next);
    setAllOf(null);
  };
  const clear = (): void => {
    setSelected(new Set());
    setAllOf(null);
  };
  const selectAll = (): void =>
    void run(() => api.walletAddresses(query)).then((found) => {
      if (!found) return;
      setSelected((before) => new Set([...before, ...found]));
      setAllOf(list);
    });

  const sortable = (key: WalletSort, label: string) => (
    <button type="button" className="inline-flex items-center gap-1 hover:text-ink" onClick={() => setSort({ key, desc: sort.key === key ? !sort.desc : key !== 'index' })}>
      {label}
      {sort.key === key && (sort.desc ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
    </button>
  );
  const ariaSort = (key: WalletSort) => (sort.key !== key ? undefined : sort.desc ? 'descending' : 'ascending');

  return (
    <>
      <PageHeader title={tr('Wallets')}>
        {walletCount > 0 && (
          <>
            <Button icon={RefreshCw} busy={busy || scan.running} onClick={() => void run(() => api.scan())}>
              {tr('Scan balances')}
            </Button>
            <Button icon={Download} onClick={() => void run(() => downloadExport('wallets.csv'), tr('Exported wallets.csv'))}>
              {tr('Export CSV')}
            </Button>
          </>
        )}
        <Button tone="primary" icon={Plus} onClick={() => setDialog({ kind: 'import' })}>
          {tr('Import wallets')}
        </Button>
      </PageHeader>

      <div className="mb-4 space-y-2 empty:hidden">
        {keylessWallets > 0 && (
          <Notice tone="warn" actions={<Button icon={KeyRound} onClick={() => setDialog({ kind: 'import' })}>{tr('Load keys again')}</Button>}>
            {tr('{0} {0|wallet has|wallets have} no private key in memory, so only {0|its balance|their balances} can be viewed.', count(keylessWallets))}
            {!vault.encrypted && ` ${tr('You are in a temporary session. Keys are not kept after the app closes.')}`}
          </Notice>
        )}
        <UnreadNotice />
      </div>

      {walletCount === 0 ? (
        <Panel>
          <Empty icon={Wallet} title={tr('No wallets yet')}>
            {tr('Paste a list of private keys or choose a TXT or CSV file. The app derives the addresses and checks for duplicates.')}
          </Empty>
        </Panel>
      ) : (
        <Panel flush>
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
            <TextInput className="max-w-72" placeholder={tr('Search address or label')} aria-label={tr('Search wallets')} value={search} onChange={(e) => setSearch(e.target.value)} />
            <select className="field max-w-72" aria-label={tr('Filter wallets')} value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">{tr('All wallets')}</option>
              <option value="native">{tr('Holding {0} ({1} {1|wallet|wallets})', coin, count(portfolio?.nativeHolderCount ?? 0))}</option>
              {held.map((t) => (
                <option key={t.address} value={t.address}>
                  {tr('Holding {0} ({1} {1|wallet|wallets})', t.symbol, count(t.holderCount))}
                </option>
              ))}
              <option value={UNREAD}>{tr('Not read completely ({0} {0|wallet|wallets})', count(unreadWallets))}</option>
            </select>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {selected.size > 0 ? (
                <>
                  <span className="num text-dim">{tr('{0} {0|wallet|wallets} selected', count(selected.size))}</span>
                  <Button tone="ghost" onClick={clear}>
                    {tr('Clear selection')}
                  </Button>
                  <Button icon={RefreshCw} disabled={scan.running} onClick={() => void run(() => api.scan({ wallets: [...selected] }))}>
                    {tr('Refresh')}
                  </Button>
                  <Button icon={ClipboardList} onClick={() => void copyText([...selected].join('\n'), tr('{0} {0|address|addresses}', count(selected.size)))}>
                    {tr('Copy address')}
                  </Button>
                  <Button icon={Trash2} tone="danger" onClick={() => setDialog({ kind: 'delete', addresses: [...selected] })}>
                    {tr('Delete')}
                  </Button>
                </>
              ) : (
                <span className="num text-dim">
                  {tr('{0}/{1} wallets', count(data.total), count(walletCount))}
                </span>
              )}
            </div>
          </div>
          <TableFrame>
            <table className="data-table">
              <thead>
                <tr>
                  <th className="w-10">
                    <input
                      type="checkbox"
                      aria-label={tr('Select all filtered wallets')}
                      title={tr('Select all filtered wallets')}
                      disabled={busy}
                      checked={allSelected}
                      onChange={(e) => (e.target.checked ? selectAll() : clear())}
                    />
                  </th>
                  <th aria-sort={ariaSort('index')}>{sortable('index', tr('No.'))}</th>
                  <th>{tr('Wallet address')}</th>
                  <th className="right" aria-sort={ariaSort('bnb')}>{sortable('bnb', coin)}</th>
                  <th className="right" aria-sort={ariaSort('usd')}>{sortable('usd', tr('Total USD'))}</th>
                  <th className="right" aria-sort={ariaSort('tokens')}>{sortable('tokens', tr('Token types'))}</th>
                  <th>{tr('Status')}</th>
                  <th>{tr('Blockchain connection')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.rows.map((w) => (
                  <tr key={w.address}>
                    <td>
                      <input type="checkbox" aria-label={tr('Select wallet {0}', w.address)} checked={selected.has(w.address)} onChange={() => toggle(w.address)} />
                    </td>
                    <td className="num text-dim">{count(w.index)}</td>
                    <td>
                      <AddressText value={w.address} /> {w.isMaster && <Tag title={tr('Gas funding wallet')}>{tr('Master Gas Wallet')}</Tag>}
                      {w.label && <div className="text-[13px] text-faint">{w.label}</div>}
                    </td>
                    <td className="right" title={w.bnb ? exactUnits(w.bnb, 18) : undefined}>
                      {w.bnb === null ? '—' : shortUnits(w.bnb, 18)}
                    </td>
                    <td className="right">{usd(w.usdMicros)}</td>
                    <td className="right">{w.tokenCount}</td>
                    <td>{w.hasKey ? <Status tone="good">{tr('Ready to sign')}</Status> : <Status tone="mute">{tr('View only')}</Status>}</td>
                    <td>
                      {w.scanError ? (
                        <span title={say(w.scanError)}>
                          <Status tone="bad">{tr('Balance read error')}</Status>
                        </span>
                      ) : w.updatedAt ? (
                        <span className="num">
                          <Status tone="good">{ago(w.updatedAt)}</Status>
                        </span>
                      ) : (
                        <Status tone="mute">{tr('Not scanned')}</Status>
                      )}
                    </td>
                    <td className="right whitespace-nowrap">
                      <IconButton icon={Coins} label={tr('View tokens in this wallet')} onClick={() => setDialog({ kind: 'holdings', wallet: w })} />
                      <IconButton icon={Pencil} label={tr('Edit label')} onClick={() => setDialog({ kind: 'label', wallet: w })} />
                      <IconButton icon={Trash2} label={tr('Delete wallet')} onClick={() => setDialog({ kind: 'delete', addresses: [w.address] })} />
                    </td>
                  </tr>
                ))}
                {data.total === 0 && (
                  <tr>
                    <td colSpan={9} className="py-8! text-center text-dim">
                      {tr('No wallets match the filter')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </TableFrame>
          {pager}
        </Panel>
      )}

      {dialog?.kind === 'import' && <ImportDialog onClose={close} />}
      {dialog?.kind === 'label' && <LabelDialog wallet={dialog.wallet} onClose={close} />}
      {dialog?.kind === 'holdings' && <WalletDialog wallet={dialog.wallet} onClose={close} />}
      {dialog?.kind === 'delete' && (
        <DeleteDialog
          addresses={dialog.addresses}
          onClose={close}
          onDone={() => {
            clear();
            close();
          }}
        />
      )}
    </>
  );
}
