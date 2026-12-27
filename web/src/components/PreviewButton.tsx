import { useQuery } from '@tanstack/react-query';
import { ClipboardCheck, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Job, PlanProgress } from '../../../shared/types.ts';
import { api } from '../lib/api.ts';
import { ApiError } from '../lib/errors.ts';
import { count } from '../lib/format.ts';
import { useAction } from '../lib/hooks.ts';
import { tr } from '../lib/i18n.ts';
import type { UiText } from '../lib/i18n.ts';
import { Button, cx, ProgressBar } from './ui.tsx';

const PHASE: Record<PlanProgress['phase'], UiText> = { balances: 'Reading balances', checks: 'Checking wallets' };

/** Creates the preview of a batch. This takes a while for tens of thousands of wallets, so it shows how far it is. */
export function PreviewButton({ label, disabled, className, plan, onReady }: { label: string; disabled: boolean; className?: string; plan: () => Promise<Job>; onReady: (job: Job) => void }) {
  const { run } = useAction();
  const [working, setWorking] = useState(false);
  const isWorking = useRef(false);
  const { data: progress } = useQuery({ queryKey: ['preview'], queryFn: api.previewProgress, refetchInterval: 700, enabled: working });

  // Nobody waits for the result any more when the page is left.
  useEffect(
    () => () => {
      if (isWorking.current) void api.stopPreview().catch(() => undefined);
    },
    [],
  );

  const start = async (): Promise<void> => {
    isWorking.current = true;
    setWorking(true);
    const job = await run(() =>
      plan().catch((err: unknown) => {
        if (err instanceof ApiError && err.code === 'STOPPED') return null;
        throw err;
      }),
    );
    isWorking.current = false;
    setWorking(false);
    if (job) onReady(job);
  };

  if (!working) {
    return (
      <Button tone="primary" icon={ClipboardCheck} className={cx(className)} disabled={disabled} onClick={() => void start()}>
        {label}
      </Button>
    );
  }
  const { phase = 'balances', done = 0, total = 0 } = progress ?? {};
  return (
    <div className="flex min-w-72 items-center gap-3" role="status">
      <div className="min-w-0 flex-1">
        <div className="mb-1.5 flex justify-between gap-3 text-[13px] text-dim">
          <span>{tr(PHASE[phase])}</span>
          {total > 0 && (
            <span className="num">
              {count(done)}/{count(total)}
            </span>
          )}
        </div>
        <ProgressBar value={done} total={total} label={tr('Preview progress')} />
      </div>
      <Button icon={Square} onClick={() => void api.stopPreview().catch(() => undefined)}>
        {tr('Stop')}
      </Button>
    </div>
  );
}
