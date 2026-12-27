import { Eye, EyeOff, FileUp, X } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { ImportResult } from '../../../shared/types.ts';
import { api } from '../lib/api.ts';
import { count } from '../lib/format.ts';
import { useAction, useReadyState } from '../lib/hooks.ts';
import { say, tr } from '../lib/i18n.ts';
import { toast } from '../lib/toast.ts';
import { Button, Dialog, Field, Notice, NumberField, Tabs } from './ui.tsx';

/** The same limit as on the server: room for 100,000 lines with a key, an address and a label. */
const MAX_CHARS = 16_000_000;
/** A text field with tens of thousands of lines makes the browser slow, so a longer list is only counted. */
const MAX_SHOWN_CHARS = 100_000;
/** The same limit as on the server. */
const MAX_WALLETS = 100_000;

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const { vault, network } = useReadyState();
  const { busy, run } = useAction();
  const [mode, setMode] = useState<'keys' | 'phrases'>('keys');
  const [accounts, setAccounts] = useState(1);
  const [text, setText] = useState('');
  const [visible, setVisible] = useState(false);
  const [check, setCheck] = useState<ImportResult | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const isLong = text.length > MAX_SHOWN_CHARS;
  const lines = useMemo(() => (isLong ? text.split('\n').filter((l) => l.trim() !== '').length : 0), [text, isLong]);

  const change = (value: string): void => {
    if (value.length > MAX_CHARS) return toast.bad(tr('The list is too long (16 MB at most)'));
    setText(value);
    setCheck(null);
  };
  const close = (): void => {
    // Do not leave private keys in React state after the dialog closes.
    setText('');
    onClose();
  };
  const phrases = mode === 'phrases';
  const validAccounts = !phrases || (Number.isInteger(accounts) && accounts >= 1 && accounts <= MAX_WALLETS);
  const send = (dryRun: boolean): Promise<ImportResult> => api.importWallets(text, dryRun, phrases ? accounts : undefined);
  const ready = check ? check.added + check.reattached : 0;

  return (
    <Dialog
      title={phrases ? 'Import seed phrase' : 'Import private key'}
      wide
      onClose={close}
      footer={
        <>
          <Button onClick={close}>{tr('Close')}</Button>
          {check && ready > 0 ? (
            <Button
              tone="primary"
              busy={busy}
              onClick={() =>
                void run(() => send(false), (r) => tr('Imported {0} {0|wallet|wallets}', count(r.added + r.reattached))).then((r) => {
                  if (r) close();
                })
              }
            >
              {tr('Import {0} {0|wallet|wallets}', count(ready))}
            </Button>
          ) : (
            <Button
              tone="primary"
              busy={busy}
              disabled={text.trim() === '' || !validAccounts}
              onClick={() => void run(() => send(true)).then((r) => setCheck(r ?? null))}
            >
              {tr('Check')}
            </Button>
          )}
        </>
      }
    >
      <fieldset disabled={busy} className="space-y-4">
        <Tabs
          value={mode}
          onChange={(m) => {
            setMode(m);
            setCheck(null);
          }}
          options={[
            ['keys', 'Import private key'],
            ['phrases', 'Import seed phrase'],
          ]}
        />
        <Field
          label={phrases ? tr('Seed phrase list') : tr('Private key list')}
          hint={
            phrases
              ? tr('One seed phrase per line (12 to 24 English words). A CSV may also have label and address columns.')
              : tr('One key per line (64 hex characters, with or without 0x). A CSV may also have label and address columns.')
          }
        >
          {(id) =>
            isLong ? (
              <div id={id} className="flex items-center justify-between gap-3 rounded-md border border-line-strong bg-canvas py-2 pr-2 pl-3">
                <span>
                  <strong className="num">{tr('{0} lines loaded', count(lines))}</strong>{' '}
                  <span className="text-dim">{tr('Such a long list is not shown here.')}</span>
                </span>
                <Button icon={X} tone="ghost" disabled={busy} onClick={() => change('')}>
                  {tr('Clear')}
                </Button>
              </div>
            ) : (
              <textarea
                id={id}
                rows={9}
                value={text}
                onChange={(e) => change(e.target.value)}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData('text');
                  if (pasted.length <= MAX_SHOWN_CHARS) return;
                  e.preventDefault();
                  change(text.trim() === '' ? pasted : `${text}\n${pasted}`);
                }}
                // Spell check is off: Chrome's enhanced version sends the field content to Google.
                spellCheck={false}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                data-gramm="false"
                className={`field resize-y font-mono text-[13px] ${visible ? '' : 'masked'}`}
              />
            )
          }
        </Field>
        <div className="flex gap-2">
          <Button icon={FileUp} disabled={busy} onClick={() => file.current?.click()}>
            {tr('Choose TXT / CSV file')}
          </Button>
          {!isLong && (
            <Button icon={visible ? EyeOff : Eye} tone="ghost" onClick={() => setVisible(!visible)}>
              {visible ? tr('Hide content') : tr('Show content')}
            </Button>
          )}
          <input
            ref={file}
            type="file"
            accept=".txt,.csv,text/plain,text/csv"
            className="hidden"
            onChange={(e) => {
              const picked = e.target.files?.[0];
              e.target.value = '';
              if (picked) void picked.text().then(change);
            }}
          />
        </div>

        {phrases && (
          <NumberField
            label={tr('Wallets per seed phrase')}
            value={accounts}
            onChange={(n) => {
              setAccounts(n);
              setCheck(null);
            }}
            min={1}
            max={MAX_WALLETS}
            hint={tr("Taken in order from the first one (Account 1, 2, 3… in MetaMask, path m/44'/60'/0'/0/n). A line with an address imports only that wallet.")}
          />
        )}

        {check && (
          <div className="space-y-3">
            {ready > 0 && (
              <Notice tone="good" title={tr('{0} valid {0|wallet|wallets}', count(ready))}>
                {check.reattached > 0 && `${tr('{0} of them {0|is|are} already in the list and will get {0|its key|their keys} back.', count(check.reattached))} `}
                {tr('Compare the addresses below with your own wallets before importing.')}
              </Notice>
            )}
            {check.duplicates > 0 && <Notice tone="info">{tr('Skipped {0} duplicate {0|key|keys}.', count(check.duplicates))}</Notice>}
            {check.errorCount > 0 && (
              <Notice tone="warn" title={tr('{0} {0|line|lines} could not be imported', count(check.errorCount))}>
                <ul className="max-h-40 overflow-auto">
                  {check.errors.map((e) => (
                    <li key={e.line}>
                      {tr('Line {0}', count(e.line))}: {say(e.message)}
                    </li>
                  ))}
                  {check.errorCount > check.errors.length && <li>{tr('and {0} more', count(check.errorCount - check.errors.length))}</li>}
                </ul>
              </Notice>
            )}
            {ready > 0 && (
              <div>
                {ready > check.sample.length && <p className="mb-1.5 text-dim">{tr('The first {0} of {1} addresses', count(check.sample.length), count(ready))}</p>}
                <ol className="max-h-52 list-decimal overflow-auto rounded-md border border-line bg-canvas py-2 pr-3 pl-12 font-mono text-[13px]">
                  {check.sample.map((a) => (
                    <li key={a}>{a}</li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        )}

        <p className="text-[13px] text-faint">
          {vault.encrypted
            ? tr('The keys will be encrypted with your vault password and saved on this computer.')
            : tr('The keys stay in memory only and are gone when the app closes. To save them, create an encrypted vault in Settings.')}
          {!network.isTest && ` ${tr('Private keys never leave this computer. Only the wallet addresses are sent to the RPC to read balances.')}`}
          {phrases && ` ${tr('The seed phrase itself is not saved.')}`}
        </p>
      </fieldset>
    </Dialog>
  );
}
