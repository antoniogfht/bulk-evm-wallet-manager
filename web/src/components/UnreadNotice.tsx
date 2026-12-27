import { RefreshCw } from 'lucide-react';
import { api } from '../lib/api.ts';
import { count } from '../lib/format.ts';
import { useAction, useReadyState } from '../lib/hooks.ts';
import { tr } from '../lib/i18n.ts';
import { Button, Notice } from './ui.tsx';

/** Without this, nobody would notice that wallets are missing from a total or from a list of holders. */
export function UnreadNotice() {
  const { scan, dashboard } = useReadyState();
  const { busy, run } = useAction();
  const unread = dashboard.unreadWallets;
  if (unread === 0) return null;
  const text = tr('The balances of {0} {0|wallet|wallets} are missing or incomplete, so totals and lists can be too low.', count(unread));
  if (scan.running) {
    return (
      <Notice tone="info">
        {text} {tr('They are being read right now.')}
      </Notice>
    );
  }
  return (
    <Notice
      tone="warn"
      actions={
        <Button icon={RefreshCw} busy={busy} onClick={() => void run(() => api.scan({ unread: true }))}>
          {tr('Read only these')}
        </Button>
      }
    >
      {text}
    </Notice>
  );
}
