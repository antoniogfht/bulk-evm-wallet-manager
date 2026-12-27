import { Fuel, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { MAX_MASTER_ACCOUNT } from '../../../shared/constants.ts';
import type { Address, Job } from '../../../shared/types.ts';
import { JobPreview } from '../components/JobPreview.tsx';
import { PreviewButton } from '../components/PreviewButton.tsx';
import { TxTable } from '../components/TxTable.tsx';
import { AddressText, Button, Dialog, Field, Loading, Notice, NumberField, PageHeader, Panel, SecretInput, Status, Tabs, Tag, TextInput, Toggle, usePaged } from '../components/ui.tsx';
import { UnreadNotice } from '../components/UnreadNotice.tsx';
import { WalletPicker } from '../components/WalletPicker.tsx';
import { api } from '../lib/api.ts';
import { ago, bnb, count, gwei } from '../lib/format.ts';
import { useAction, useAssetWallets, useReadyState } from '../lib/hooks.ts';
import { coin, tr } from '../lib/i18n.ts';
import { useSection } from '../lib/settings.ts';

/** Typical gas of one token transfer, for illustration only. The preview always estimates per wallet. */
const TYPICAL_TRANSFER_GAS = 65_000n;

/** Finds one wallet of a list that may be far too long to choose from. */
function WalletSearch({ value, onChange }: { value: Address | null; onChange: (address: Address) => void }) {
  const [search, setSearch] = useState('');
  const query = { search: search.trim() };
  const { data, pager } = usePaged({
    list: ['wallets', 'search', query],
    size: 8,
    load: (page) => api.wallets({ ...query, sort: 'index', desc: false, ...page }),
  });
  return (
    <Field label={tr('Wallet')}>
      {(id) => (
        <>
          <TextInput id={id} placeholder={tr('Search address or label')} value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="mt-2 rounded-md border border-line">
            <ul>
              {data?.rows.map((w) => (
                <li key={w.address} className="border-t border-line first:border-t-0">
                  <label className="flex items-center gap-2.5 px-3 py-1.5">
                    <input type="radio" name="master" checked={value === w.address} disabled={!w.hasKey} onChange={() => onChange(w.address)} />
                    <AddressText value={w.address} />
                    <span className="min-w-0 flex-1 truncate text-faint">{w.label}</span>
                    {!w.hasKey && <Tag>{tr('Key not loaded')}</Tag>}
                  </label>
                </li>
              ))}
              {data?.total === 0 && <li className="px-3 py-2 text-dim">{tr('No wallets found')}</li>}
            </ul>
            {pager}
          </div>
        </>
      )}
    </Field>
  );
}

function MasterDialog({ onClose }: { onClose: () => void }) {
  const { vault } = useReadyState();
  const { busy, run } = useAction();
  const [tab, setTab] = useState<'key' | 'phrase' | 'wallet'>('key');
  const [key, setKey] = useState('');
  const [phrase, setPhrase] = useState('');
  const [account, setAccount] = useState(1);
  /** Address of the seed phrase and account above, shown before it is used. */
  const [found, setFound] = useState<Address | null>(null);
  const [address, setAddress] = useState<Address | null>(null);
  const validAccount = Number.isInteger(account) && account >= 1 && account <= MAX_MASTER_ACCOUNT;
  const ready = tab === 'key' ? key.trim() !== '' : tab === 'phrase' ? found !== null : address !== null;
  const submit = (): void => {
    const input = tab === 'phrase' ? { phrase, account } : tab === 'key' || !address ? { privateKey: key.trim() } : { address };
    setKey('');
    setPhrase('');
    setFound(null);
    void run(() => api.setMaster(input), tr('The Master Gas Wallet is set')).then((r) => {
      if (r) onClose();
    });
  };
  return (
    <Dialog
      title={tr('Set Master Gas Wallet')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{tr('Close')}</Button>
          {tab === 'phrase' && !found ? (
            <Button
              tone="primary"
              busy={busy}
              disabled={phrase.trim() === '' || !validAccount}
              onClick={() => void run(() => api.checkMaster({ phrase, account })).then((r) => setFound(r?.address ?? null))}
            >
              {tr('Show address')}
            </Button>
          ) : (
            <Button tone="primary" busy={busy} disabled={!ready} onClick={submit}>
              {tr('Use as Master Gas Wallet')}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <Tabs
          value={tab}
          onChange={setTab}
          options={[
            ['key', tr('Enter a private key')],
            ['phrase', tr('Enter a seed phrase')],
            ['wallet', tr('Choose an imported wallet')],
          ]}
        />
        {tab === 'phrase' && (
          <fieldset disabled={busy} className="space-y-4">
            <Field label={tr('Seed phrase of the Master Gas Wallet')} hint={tr('12 to 24 English words. The phrase is not saved, only the private key of the one wallet you choose.')}>
              {(id) => (
                <SecretInput
                  id={id}
                  value={phrase}
                  onChange={(e) => {
                    setPhrase(e.target.value);
                    setFound(null);
                  }}
                  onPaste={(e) => {
                    // A one-line field drops line breaks, which would join the words of a phrase with one word per line.
                    e.preventDefault();
                    setPhrase(e.clipboardData.getData('text').trim().replace(/\s+/g, ' '));
                    setFound(null);
                  }}
                />
              )}
            </Field>
            <NumberField
              label={tr('Account number')}
              value={account}
              onChange={(n) => {
                setAccount(n);
                setFound(null);
              }}
              min={1}
              max={MAX_MASTER_ACCOUNT}
              hint={tr('Account 1 is the first wallet, as in MetaMask. Only this one wallet is used.')}
            />
            {found && (
              <Notice tone="good" title={tr('Is this your Master Gas Wallet?')}>
                <AddressText value={found} full />
              </Notice>
            )}
          </fieldset>
        )}
        {tab === 'key' && (
          <Field
            label={tr('Private key of the Master Gas Wallet')}
            hint={vault.encrypted ? tr('The key is encrypted with your vault password and saved on this computer.') : tr('The key stays in memory only and is gone when the app closes.')}
          >
            {(id) => <SecretInput id={id} value={key} onChange={(e) => setKey(e.target.value)} />}
          </Field>
        )}
        {tab === 'wallet' && <WalletSearch value={address} onChange={setAddress} />}
        <Notice tone="info">{tr('Use a separate wallet with just enough {coin} for gas. Do not use a wallet that holds large assets.')}</Notice>
      </div>
    </Dialog>
  );
}

function MasterPanel() {
  const { master, settings, networkStatus, scan } = useReadyState();
  const { busy, run } = useAction();
  const [editing, setEditing] = useState(false);
  const balance = master?.bnb ?? null;
  // Only a hint in the interface. The real limit is computed with BigInt on the server.
  const low = balance !== null && Number(balance) / 1e18 <= Number(settings.gas.masterReserveBnb);
  return (
    <Panel
      title={tr('Master Gas Wallet')}
      actions={
        master && (
          <>
            <Button icon={RefreshCw} busy={busy || scan.running} onClick={() => void run(() => api.scan({ wallets: [master.address] }))}>
              {tr('Refresh')}
            </Button>
            <Button onClick={() => setEditing(true)}>{tr('Change wallet')}</Button>
            <Button tone="ghost" onClick={() => void run(api.clearMaster, tr('Master Gas Wallet removed'))}>
              {tr('Remove')}
            </Button>
          </>
        )
      }
    >
      {master ? (
        <div className="space-y-3">
          <AddressText value={master.address} full />
          <div className="flex flex-wrap items-end gap-x-10 gap-y-3">
            <div>
              <p className="text-dim">{tr('{coin} balance')}</p>
              <p className="num text-2xl font-semibold">{master.bnb === null ? '—' : bnb(master.bnb)}</p>
              <p className="text-[13px] text-faint">{ago(master.updatedAt)}</p>
            </div>
            <div>
              <p className="text-dim">{tr('Current gas price')}</p>
              <p className="num text-2xl font-semibold">{networkStatus.gasPrice ? gwei(networkStatus.gasPrice) : '—'}</p>
              <p className="text-[13px] text-faint">gwei</p>
            </div>
            <div>
              <p className="text-dim">{tr('Fee for one token transfer')}</p>
              <p className="num text-2xl font-semibold">
                {networkStatus.gasPrice ? bnb(TYPICAL_TRANSFER_GAS * BigInt(networkStatus.gasPrice), 8) : '—'}
              </p>
              <p className="text-[13px] text-faint">{tr('{coin}, based on 65,000 gas. The preview shows the real figure.')}</p>
            </div>
          </div>
          {!master.hasKey && <Notice tone="warn">{tr('The key of the Master Gas Wallet is not in memory. Click Change wallet to enter it again.')}</Notice>}
          {low && <Notice tone="warn">{tr('The balance of the Master Gas Wallet is not above the reserve, so it cannot fund gas yet. Add more {coin}.')}</Notice>}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-xl text-dim">{tr('The Master Gas Wallet funds {coin} to source wallets that are short of gas and gets the leftover {coin} back after the token transfer.')}</p>
          <Button tone="primary" icon={Fuel} onClick={() => setEditing(true)}>
            {tr('Set Master Gas Wallet')}
          </Button>
        </div>
      )}
      {editing && <MasterDialog onClose={() => setEditing(false)} />}
    </Panel>
  );
}

function ConfigPanel() {
  const { draft, patch, save, dirty, busy } = useSection('gas');
  return (
    <Panel
      title={tr('Gas funding and sweep')}
      actions={
        <Button tone={dirty ? 'primary' : 'plain'} disabled={!dirty} busy={busy} onClick={save}>
          {tr('Save changes')}
        </Button>
      }
    >
      <div className="grid gap-x-8 gap-y-5 lg:grid-cols-2">
        <div className="space-y-4">
          <Toggle checked={draft.autoFund} onChange={(autoFund) => patch({ autoFund })} label={tr('Fund {coin} automatically for wallets short of gas')} hint={tr('The default when you create a new batch.')} />
          <Toggle checked={draft.autoSweep} onChange={(autoSweep) => patch({ autoSweep })} label={tr('Sweep leftover {coin} back to the Master Gas Wallet automatically')} />
          <Toggle
            checked={draft.sweepOnFailure}
            onChange={(sweepOnFailure) => patch({ sweepOnFailure })}
            label={tr('Sweep even when the token transfer fails')}
            hint={tr('When on, retrying a failed wallet needs gas funding again.')}
          />
          <Field label={tr('Minimum {coin} kept in Master Gas Wallet')} hint={tr('Gas funding never takes the Master Gas Wallet below this level.')}>
            {(id) => <TextInput id={id} inputMode="decimal" value={draft.masterReserveBnb} onChange={(e) => patch({ masterReserveBnb: e.target.value })} />}
          </Field>
        </div>
        <div className="grid content-start gap-4 sm:grid-cols-2">
          <NumberField label={tr('{coin} buffer')} unit="%" value={draft.safetyBufferPct} onChange={(safetyBufferPct) => patch({ safetyBufferPct })} min={0} max={300} hint={tr('Added to the {coin} needed')} />
          <NumberField label={tr('Gas limit buffer')} unit="%" value={draft.limitBufferPct} onChange={(limitBufferPct) => patch({ limitBufferPct })} min={0} max={200} hint={tr('Added to the estimated gas')} />
          <NumberField label={tr('Gas price vs. network')} unit="%" value={draft.priceMultiplierPct} onChange={(priceMultiplierPct) => patch({ priceMultiplierPct })} min={100} max={500} hint={tr('100 means unchanged')} />
          <span className="max-sm:hidden" />
          <Field label={tr('Minimum gas price (gwei)')}>
            {(id) => <TextInput id={id} inputMode="decimal" value={draft.minGasPriceGwei} onChange={(e) => patch({ minGasPriceGwei: e.target.value })} />}
          </Field>
          <Field label={tr('Maximum gas price (gwei)')} hint={tr('Above this, the app stops and does not send')}>
            {(id) => <TextInput id={id} inputMode="decimal" value={draft.maxGasPriceGwei} onChange={(e) => patch({ maxGasPriceGwei: e.target.value })} />}
          </Field>
        </div>
      </div>
    </Panel>
  );
}

function SweepPanel({ onPreview }: { onPreview: (job: Job) => void }) {
  const { master } = useReadyState();
  const { data } = useAssetWallets('native');
  const [selected, setSelected] = useState<ReadonlySet<Address>>(new Set());
  const rows = useMemo(() => data?.filter((w) => !w.isMaster), [data]);
  if (!rows) return <Loading />;
  return (
    <Panel
      title={tr('Sweep {coin} from source wallets')}
      flush
      actions={
        <PreviewButton
          label={!master ? tr('Set Master Gas Wallet first') : selected.size === 0 ? tr('Select wallets to sweep') : tr('Preview {0} {0|wallet|wallets}', count(selected.size))}
          disabled={!master || selected.size === 0}
          plan={() => api.planSweep([...selected])}
          onReady={onPreview}
        />
      }
    >
      <WalletPicker rows={rows} selected={selected} onChange={setSelected} symbol={coin} decimals={18} />
    </Panel>
  );
}

export function GasPage() {
  const { master } = useReadyState();
  const [preview, setPreview] = useState<Job | null>(null);
  const [history, setHistory] = useState<'fund' | 'sweep'>('fund');
  if (preview) {
    return (
      <>
        <PageHeader title={tr('{coin} sweep preview')} />
        <JobPreview job={preview} onBack={() => setPreview(null)} />
      </>
    );
  }
  return (
    <>
      <PageHeader title="Gas Manager">{master?.hasKey && <Status tone="good">{tr('Master Gas Wallet is ready')}</Status>}</PageHeader>
      <div className="space-y-5">
        <MasterPanel />
        <ConfigPanel />
        <UnreadNotice />
        <SweepPanel onPreview={setPreview} />
        <Panel
          title={tr('Gas funding and sweep history')}
          flush
          actions={
            <Tabs
              value={history}
              onChange={setHistory}
              options={[
                ['fund', tr('Fund gas')],
                ['sweep', tr('Sweep')],
              ]}
            />
          }
        >
          <TxTable key={history} purpose={history} />
        </Panel>
      </div>
    </>
  );
}
