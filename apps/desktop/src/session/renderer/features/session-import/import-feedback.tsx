import { Check, CircleAlert, RotateCcw } from '@/lib/icons';
import { Button } from '@renderer/lib/ui/button';
import { DialogTitle } from '@renderer/lib/ui/dialog';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { LocalSessionRow } from '@shared/core/session-import/session-import';
import { SessionTabAvatar } from '../sessions/session-tab-avatar';
import { countOutcomes, type ImportOutcome } from './import-runner';
import './import-feedback.css';

export type ImportState =
  | { phase: 'working'; rows: LocalSessionRow[]; done: number; retry: boolean }
  | { phase: 'finished'; results: ImportOutcome[] };

const stage = 'import-stage flex min-h-0 flex-1 flex-col items-center overflow-y-auto p-6 text-center';
const subtitle = 'mt-2 max-w-full truncate text-sm text-[var(--text-secondary)]';

function Progress({ rows, done, retry }: Extract<ImportState, { phase: 'working' }>) {
  const { translate } = useSessionMessages();
  const current = rows[Math.min(done, rows.length - 1)]?.title;
  const total = rows.length;
  return <div className={stage} role="status">
    <div className="mb-4 grid size-16 shrink-0 place-items-center"><div className="import-spinner" /></div>
    <DialogTitle>{translate(retry ? 'sessionImport.retrying' : total === 1 ? 'sessionImport.working' : 'sessionImport.workingBatch')}</DialogTitle>
    {total === 1 ? <p className={subtitle}>{current}</p> : <>
      <div role="progressbar" aria-label={translate('sessionImport.progress', { count: done, total })}
        aria-valuenow={done} aria-valuemin={0} aria-valuemax={total}
        className="mt-5 h-1 w-5/6 shrink-0 overflow-hidden rounded-full bg-[var(--border)]">
        <div className="h-full rounded-full bg-[var(--fg)] origin-left transition-transform duration-[var(--dur-med)] motion-reduce:transition-none"
          style={{ transform: `scaleX(${done / total})` }} />
      </div>
      <div className="mt-2 flex w-5/6 justify-between gap-3 text-xs text-[var(--text-secondary)]">
        <span className="truncate">{current}</span>
        <span className="shrink-0 tabular-nums">{done} / {total}</span>
      </div>
    </>}
  </div>;
}

export function ImportFeedback({ state, onClose, onRetry }: {
  state: ImportState;
  onClose: () => void;
  onRetry: (rows: LocalSessionRow[]) => void;
}) {
  const { translate } = useSessionMessages();
  if (state.phase === 'working') return <Progress {...state} />;
  const { results } = state;
  const single = results.length === 1 ? results[0] : null;
  const counts = countOutcomes(results);
  const failures = results.filter(item => item.kind === 'failed');
  const summary = [
    counts.imported && translate(counts.failed ? 'sessionImport.summaryImported' : 'sessionImport.addedCount', { count: counts.imported }),
    counts.existing && translate('sessionImport.summaryExisting', { count: counts.existing }),
    counts.failed && translate('sessionImport.summaryFailed', { count: counts.failed }),
  ].filter(Boolean).join(translate('sessionImport.summarySeparator'));

  if (failures.length) return <div className={stage + ' import-failures'}>
    <div className="mb-3 grid size-12 shrink-0 place-items-center rounded-full bg-[var(--warn-tint)] text-[var(--warn-fg)]">
      <CircleAlert aria-hidden size={24} />
    </div>
    <DialogTitle>{translate(failures.length === results.length ? 'sessionImport.failedTitle' : 'sessionImport.partial')}</DialogTitle>
    <p role="status" className="mt-1 text-sm text-[var(--text-secondary)]">{summary}</p>
    <div className="my-4 min-h-16 w-full divide-y divide-border overflow-y-auto rounded-xl border border-border text-left">
      {failures.map(({ row, message }) => <div key={row.filePath} className="px-4 py-3">
        <div className="truncate text-sm font-medium" title={row.cwd ?? undefined}>{row.title}</div>
        <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)] [overflow-wrap:anywhere]">{message}</p>
      </div>)}
    </div>
    <div className="flex shrink-0 items-center gap-3">
      <Button variant="ghost" onClick={onClose}>{translate('common.close')}</Button>
      <Button className="bg-primary text-primary-foreground" onClick={() => onRetry(failures.map(item => item.row))}><RotateCcw aria-hidden />{translate('sessionImport.retryFailed')}</Button>
    </div>
  </div>;

  if (single?.kind === 'imported') return <div className={stage} role="status">
    <div className="import-success relative mb-4 size-16 shrink-0">
      <SessionTabAvatar sessionId={single.sessionId} size={64} />
      <span className="absolute -right-1 -bottom-1 grid size-7 place-items-center rounded-full border-[3px] border-[var(--card)] bg-[var(--ok)] text-[var(--color-white)]">
        <Check aria-hidden className="import-check" size={15} strokeWidth={3} />
      </span>
    </div>
    <DialogTitle className="max-w-full truncate text-nowrap" title={single.row.title}>{single.row.title}</DialogTitle>
    <p className={subtitle}>{translate('sessionImport.added')}</p>
  </div>;

  return <div className={stage}>
    <div className="import-success mb-4 grid size-14 shrink-0 place-items-center rounded-full bg-[var(--ok-tint)] text-[var(--ok-fg)]">
      <Check aria-hidden className="import-check" size={30} />
    </div>
    <DialogTitle>{translate(single ? 'sessionImport.alreadyImportedTitle' : counts.existing ? 'sessionImport.finished' : 'sessionImport.success')}</DialogTitle>
    <p className={subtitle} role="status">{single ? single.row.title : summary}</p>
    <Button className="mt-6 min-w-28 bg-primary text-primary-foreground" onClick={onClose}>{translate('sessionImport.done')}</Button>
  </div>;
}
