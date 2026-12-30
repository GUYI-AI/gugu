import { EngineIcon } from '@/components/AgentHarnessIdentity';
import { HistoryWindow } from '../session-history/history-window';
import { modalStore } from '@renderer/lib/modal/modal-store';
import { runInAction } from 'mobx';
import { ArrowLeft } from '@/lib/icons';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import { replica, refreshFailure, retryOf, useReplica } from '@/lib/replica';
import { rpcOn } from '@renderer/lib/ipc';
import { DialogHeader, DialogTitle, DialogFooter } from '@renderer/lib/ui/dialog';
import { Button } from '@renderer/lib/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@renderer/lib/ui/select';
import { SearchGlyph } from '@renderer/lib/ui/search-glyph';
import { SearchInput } from '@renderer/lib/ui/search-input';
import { useDebounce } from '@renderer/lib/hooks/useDebounce';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { useWakeCloudOnce } from '@renderer/features/remote-hosts/use-wake-cloud-once';
import { machineArg } from '../session-history/history-machine-arg';
import type { SessionHistoryPage } from '@shared/core/session-history/session-history';
import { LOCAL_SESSION_ENGINE_LABEL, type LocalSessionRow, type LocalSessionEngine } from '@shared/core/session-import/session-import';
import { describeImportFailure, importDeviceChoices, importDeviceState } from './import-device';
import { LOCAL_IMPORT_DEVICE, resolveImportSource } from './import-source';
import { runImport } from './import-runner';
import { SessionPreviewPane } from './session-preview-pane';
import { ImportFeedback, type ImportState } from './import-feedback';
import { openLink } from '@/lib/guguLinks';
import { messageForUser } from '@/lib/userFacingError';
import { toast } from '@renderer/lib/hooks/use-toast';

const engines = ['all', 'claude-code', 'codex'] as const;
type Filter = LocalSessionEngine | 'all';
const batch = 80;
const available = replica({
  name: 'importableAgentSessions',
  scope: 'account',
  networkMode: 'always',
  keep: () => 30_000,
  read: async (_owner, machine: string, filter: Filter, query: string, limit: number): Promise<{ page: SessionHistoryPage; round: number }> => {
    const previous = available.peekValue(machine, filter, query, limit);
    const round = !previous ? 0
      : previous.round < 40 && previous.page.local?.pending ? previous.round + 1 : 1;
    const page = await rpcOn(machineArg(machine)).sessionHistory.list({
      source: filter === 'all' ? undefined : filter, status: 'not-imported',
      ...(round ? { mode: 'fresh' as const, hydrateBudgetMs: round === 1 ? 400 : 1200 } : { mode: 'cached' as const }),
      sort: 'updated', query, limit,
    });
    return { page, round };
  },
  refreshEvery: value => value && value.round < 40 && (!value.round || value.page.local?.pending) ? 300 : false,
});

function SessionChoices({ rows, selected, setSelected, preview, more, loadMore }: {
  more: boolean;
  loadMore: () => void;
  rows: LocalSessionRow[];
  selected: Map<string, LocalSessionRow>;
  setSelected: (next: Map<string, LocalSessionRow>) => void;
  preview: (row: LocalSessionRow) => void;
}) {
  const { translate, locale } = useSessionMessages();
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  const times = new Intl.DateTimeFormat(locale, { timeStyle: 'short' });
  const toggle = (items: LocalSessionRow[], checked: boolean) => {
    const next = new Map(selected);
    for (const row of items) {
      if (checked) next.set(row.filePath, row);
      else next.delete(row.filePath);
    }
    setSelected(next);
  };
  return <>
    <label className="flex items-center gap-3 px-2 py-2 text-xs text-foreground-muted">
      <input type="checkbox" checked={rows.every(row => selected.has(row.filePath))}
        onChange={event => toggle(rows, event.target.checked)} />{translate('sessionImport.shown')}
    </label>
    <HistoryWindow estimatedRowHeight={40} rows={rows} rowKey={row => row.filePath} more={more} loadMore={loadMore} renderRow={(row, index) => {
      const date = dates.format(row.updatedAt);
      const folder = row.cwd?.split(/[\\/]/).filter(Boolean).at(-1);
      return <div key={row.filePath}>
        {(!index || date !== dates.format(rows[index - 1]!.updatedAt)) &&
          <div className="px-2 pt-3 pb-1 text-xs text-foreground-muted">{date}</div>}
        <div className="flex items-center gap-3 rounded-lg px-2 hover:bg-row-hover">
          <input type="checkbox" aria-label={row.title} checked={selected.has(row.filePath)}
            onChange={event => toggle([row], event.target.checked)} />
          <button type="button" className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left" onClick={() => preview(row)}>
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <EngineIcon engine={row.engine} size={16} />
              <span className="truncate text-sm" title={row.title}>{row.title}</span>
            </span>
            {folder && <span className="max-w-[25%] truncate text-xs text-foreground-muted" title={row.cwd ?? undefined}>{folder}</span>}
            <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-foreground-muted">{times.format(row.updatedAt)}</span>
          </button>
        </div>
      </div>;
    }} />
  </>;
}

export default observer(function AgentImportDialog({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const { translate } = useSessionMessages();
  useEffect(() => remoteHostsStore.start(), []);
  const [machine, setMachine] = useState<string>(LOCAL_IMPORT_DEVICE);
  const [state, setState] = useState<ImportState | null>(null);

  const [leavingPicker, setLeavingPicker] = useState(false);
  const surface = useRef<HTMLDivElement>(null);
  const phase = leavingPicker ? 'picker' : state?.phase ?? 'picker';
  const previousSize = useRef<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const panel = surface.current;
    if (!panel) return;
    const { offsetWidth: width, offsetHeight: height } = panel;
    const previous = previousSize.current;
    previousSize.current = { width, height };
    if (!previous || !width || !height || (width === previous.width && height === previous.height)) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Scale from the old bounds after layout so the dialog contents only reflow once.
    const style = getComputedStyle(panel);
    panel.animate([
      { scale: `${previous.width / width} ${previous.height / height}` },
      { scale: '1' },
    ], { duration: parseFloat(style.getPropertyValue('--dur-med')), easing: style.getPropertyValue('--ease').trim() });
  }, [phase, leavingPicker]);
  useEffect(() => {
    if (!leavingPicker) return;
    const timer = setTimeout(() => setLeavingPicker(false), 150);
    return () => clearTimeout(timer);
  }, [leavingPicker]);
  const busy = leavingPicker || state?.phase === 'working';
  const results = state?.phase === 'finished' ? state.results : null;
  const single = results?.length === 1 && results[0]?.kind === 'imported' ? results[0] : null;
  useEffect(() => {
    if (!busy) return;
    runInAction(() => { modalStore.closeGuardActive = true; });
    return () => { runInAction(() => { modalStore.closeGuardActive = false; }); };
  }, [busy]);
  const choices = importDeviceChoices(translate('session.deviceLocal'), [...remoteHostsStore.hosts.values()].map(host => host.device));
  const { device, blocked } = importDeviceState(machine, choices);
  useWakeCloudOnce(machine, device?.cloudComputer === 'asleep' ? 'asleep' : 'other');
  const label = device?.label ?? machine;
  const submit = async (rows: LocalSessionRow[]) => {
    if (busy || !rows.length) return;
    const source = resolveImportSource(machine, remoteHostsStore.device(machine)?.directTerminal === true);
    // Retry only the failed rows. A one-row retry of a batch must still finish as a batch.
    const kept = results?.filter(item => item.kind !== 'failed') ?? [];
    const progress = (done: number) => setState({ phase: 'working', rows, done, retry: !!results });
    // Start work immediately, while the picker fades out.
    const motion = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!results && motion) setLeavingPicker(true);
    progress(0);
    const outcomes = await runImport(source, rows, progress, error => describeImportFailure(error, source, label, 'import', translate));
    // Let the bar reach its final value before replacing it with the batch result.
    if (rows.length > 1 && motion) await new Promise(resolve => setTimeout(resolve, 200));
    setState({ phase: 'finished', results: [...kept, ...outcomes] });
  };
  useEffect(() => {
    if (!single) return;
    const timer = setTimeout(() => {
      onClose();
      const deviceId = machineArg(machine);
      void openLink({ kind: 'session', sessionId: single.sessionId, projectId: single.projectId, ...(deviceId ? { deviceId } : {}) })
        ?.catch(error => toast({ title: messageForUser(error) }));
    }, 1150);
    return () => clearTimeout(timer);
  }, [single, machine, onClose]);
  const picker = <>
    {(choices.length > 1 || !device) && <Select value={machine}
      onValueChange={value => { if (value) setMachine(value); }}>
      <SelectTrigger className="max-w-[40%] shrink-0 truncate" aria-label={translate('sessionHistory.machineFilter')}>
        <SelectValue>{device?.label ?? translate('sessionHistory.localUnavailable')}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {choices.map(choice => <SelectItem value={choice.id} key={choice.id}>{choice.label}</SelectItem>)}
      </SelectContent>
    </Select>}
  </>;
  return <div ref={surface} className="agent-import flex min-h-0 flex-col overflow-hidden"
      data-testid="agent-import-dialog" data-import-state={phase}>
      {state && !leavingPicker ? <ImportFeedback state={state} onClose={onClose} onRetry={submit} />
        : blocked && !busy ? <>{children}<div className="flex flex-col gap-3 p-5">{picker}<p role="alert">{translate('sessionImport.remoteUnreachable', { device: device?.label ?? machine })}</p>
          <Button onClick={onClose}>{translate('common.close')}</Button></div></>
        : <div inert={leavingPicker} className="import-picker flex min-h-0 flex-1 flex-col">
          <ImportPicker key={machine} machine={machine} label={label} onImport={submit} onClose={onClose} picker={picker}>{children}</ImportPicker>
        </div>}
    </div>;
});

function useImportPage(machine: string, filter: Filter, query: string, limit: number) {
  const reading = useReplica(available, [machine, filter, query, limit]);
  const previous = useRef<{ filter: Filter; query: string; page: SessionHistoryPage } | null>(null);
  if (reading.state === 'value') previous.current = { filter, query, page: reading.value.page };
  const page = previous.current?.filter === filter && previous.current.query === query ? previous.current.page : null;
  const failure = refreshFailure(reading);
  const rows = page?.rows.flatMap(row => row.local && row.status === 'not-imported' ? [row.local] : []);
  const more = reading.state === 'value' && reading.value.page.matched > limit;
  return { page, reading, failure, rows, more };
}

function ImportPicker({ machine, label, onImport, onClose, children, picker }: {
  picker: ReactNode; children: ReactNode;
  machine: string; label: string; onImport: (rows: LocalSessionRow[]) => void; onClose: () => void;
}) {
  const { translate } = useSessionMessages();
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const query = useDebounce(search.trim(), 180);
  const [limit, setLimit] = useState(batch);
  const [preview, setPreview] = useState<LocalSessionRow | null>(null);
  const [selected, setSelected] = useState(new Map<string, LocalSessionRow>());
  const { page, reading, failure, rows, more } = useImportPage(machine, filter, query, limit);
  const picked = rows?.filter(row => selected.has(row.filePath)) ?? [];
  const source = resolveImportSource(machine, remoteHostsStore.device(machine)?.directTerminal === true);
  const describe = (error: unknown, kind: 'list' | 'preview') => describeImportFailure(error, source, label, kind, translate);
  const togglePreview = () => {
    if (!preview) return;
    const next = new Map(selected);
    if (!next.delete(preview.filePath)) next.set(preview.filePath, preview);
    setSelected(next);
    setPreview(null);
  };
  const folder = preview?.cwd?.split(/[\\/]/).filter(Boolean).at(-1);
  return <>
    {preview && <>
      <DialogHeader className="pb-4">
        <Button autoFocus size="icon" variant="ghost" aria-label={translate('common.back')} onClick={() => setPreview(null)}>
          <ArrowLeft aria-hidden />
        </Button>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <EngineIcon engine={preview.engine} size={16} />
          <DialogTitle className="min-w-0 flex-1 truncate text-left" title={preview.title}>{preview.title}</DialogTitle>
          <span className="max-w-[40%] truncate text-xs text-foreground-muted" title={[label, preview.cwd].filter(Boolean).join(' · ')}>
            {[label, folder].filter(Boolean).join(' · ')}
          </span>
        </div>
      </DialogHeader>
      <div className="min-h-0 flex-1 border-y border-border">
        <SessionPreviewPane session={preview} source={source} compactHeader describeError={error => describe(error, 'preview')} />
      </div>
      <DialogFooter>
        <Button onClick={togglePreview}>
          {translate(selected.has(preview.filePath) ? 'sessionImport.unpick' : 'sessionImport.pick')}
        </Button>
      </DialogFooter>
    </>}
    {/* Keep the list mounted so Back returns to the same scroll position. */}
    <div className={preview ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
      {!preview && children}
      <div className="flex min-h-0 flex-1 flex-col gap-2 px-5 pt-1">
      <div className="flex items-center gap-2">
      <SearchInput icon={<SearchGlyph />} containerClassName="min-w-0 flex-1 bg-[var(--input-bg)]" autoFocus value={search} placeholder={translate('sessionImport.find')} aria-label={translate('sessionImport.find')}
        onChange={event => { setSearch(event.target.value); setLimit(batch); setSelected(new Map()); }} />
      {picker}</div>
      <div className="flex gap-1">{engines.map(engine =>
        <Button key={engine} size="sm" variant={filter === engine ? 'outline' : 'ghost'} aria-pressed={filter === engine}
          onClick={() => { setFilter(engine); setLimit(batch); setSelected(new Map()); }}>
          {engine === 'all' ? translate('globalSearch.facet.all') : LOCAL_SESSION_ENGINE_LABEL[engine]}
        </Button>)}</div>
      <div className="flex min-h-0 flex-1 flex-col" inert={query !== search.trim()} key={filter + query}>
        {failure || page?.local?.codexUnavailable ? <div role="alert">
          {failure ? describe(failure, 'list') : translate('sessionImport.error.codexIndexUnreadable')}
          <Button variant="ghost" onClick={retryOf(reading)}>{translate('common.retry')}</Button>
        </div> : null}
        {!!rows?.length && <SessionChoices rows={rows} selected={selected} setSelected={setSelected} preview={setPreview} more={more} loadMore={() => setLimit(limit + batch)} />}
        <ListStatus page={page} searching={!!query || filter !== 'all'} failed={!!failure} />
      </div></div>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>{translate('common.cancel')}</Button>
        <Button disabled={!picked.length || query !== search.trim()} onClick={() => onImport(picked)}>{translate('sessionHistory.import')} ({picked.length})</Button>
      </DialogFooter>
    </div>
  </>;
}

function ListStatus({ page, searching, failed }: { page: SessionHistoryPage | null; searching: boolean; failed: boolean }) {
  const { translate } = useSessionMessages();
  if (failed || page?.local?.codexUnavailable) return null;
  if (page && !page.local?.pending && page.rows.length) return null;
  const key = !page ? 'sessionImport.loading' : page.local?.pending ? 'sessionImport.emptyHintIndexing'
    : searching ? 'sessionImport.emptyNoMatch' : 'sessionImport.none';
  return <p className="p-6 text-center text-sm text-foreground-muted" role="status">{translate(key)}</p>;
}
