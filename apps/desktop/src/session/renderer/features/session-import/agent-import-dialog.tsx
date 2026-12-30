import { HistoryWindow } from '../session-history/history-window';
import { modalStore } from '@renderer/lib/modal/modal-store';
import { runInAction } from 'mobx';
import { ArrowLeft } from '@/lib/icons';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import { replica, refreshFailure, retryOf, useReplica } from '@/lib/replica';
import { rpcOn } from '@renderer/lib/ipc';
import { DialogHeader, DialogTitle, DialogFooter } from '@renderer/lib/ui/dialog';
import { Button } from '@renderer/lib/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@renderer/lib/ui/select';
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
import { runImport, type ImportOutcome } from './import-runner';
import { SessionPreviewPane } from './session-preview-pane';
import { ImportSummary } from './import-summary';

const engines = ['all', 'claude-code', 'codex'] as const;
type Filter = LocalSessionEngine | 'all';
const batch = 80;
const available = replica({
  name: 'importableAgentSessions',
  scope: 'account',
  networkMode: 'always',
  keep: () => 30_000,
  read: async (_owner, machine: string, filter: Filter, query: string, limit: number): Promise<{ page: SessionHistoryPage; round: number }> => {
    const previous = available.peek(machine, filter, query, limit);
    const round = previous.state !== 'value' ? 0
      : previous.value.round < 40 && previous.value.page.local?.pending ? previous.value.round + 1 : 1;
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
    <HistoryWindow rows={rows} rowKey={row => row.filePath} more={more} loadMore={loadMore} renderRow={(row, index) => {
      const date = dates.format(row.updatedAt);
      const folder = row.cwd?.split(/[\\/]/).filter(Boolean).at(-1);
      return <div key={row.filePath}>
        {(!index || date !== dates.format(rows[index - 1]!.updatedAt)) &&
          <div className="px-2 pt-3 pb-1 text-xs text-foreground-muted">{date}</div>}
        <div className="flex items-center gap-3 rounded-lg px-2 hover:bg-row-hover">
          <input type="checkbox" aria-label={row.title} checked={selected.has(row.filePath)}
            onChange={event => toggle([row], event.target.checked)} />
          <button type="button" className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left" onClick={() => preview(row)}>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm" title={row.title}>{row.title}</span>
              <span className="block truncate text-xs text-foreground-muted" title={row.cwd ?? undefined}>
                {LOCAL_SESSION_ENGINE_LABEL[row.engine]}{folder && ' · ' + folder}
              </span>
            </span>
            <span className="text-xs text-foreground-muted">{times.format(row.updatedAt)}</span>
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
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!busy) return;
    runInAction(() => { modalStore.closeGuardActive = true; });
    return () => { runInAction(() => { modalStore.closeGuardActive = false; }); };
  }, [busy]);
  const choices = importDeviceChoices(translate('session.deviceLocal'), [...remoteHostsStore.hosts.values()].map(host => host.device));
  const { device, blocked } = importDeviceState(machine, choices);
  useWakeCloudOnce(machine, device?.cloudComputer === 'asleep' ? 'asleep' : 'other');
  const label = device?.label ?? machine;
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
  return <div className="flex min-h-0 flex-col overflow-hidden" style={{ height: 'min(680px, 85dvh)' }} data-testid="agent-import-dialog">
    {blocked && !busy ? <>{children}<div className="flex flex-col gap-3 p-5">{picker}
      <p role="alert">{translate('sessionImport.remoteUnreachable', { device: label })}</p>
      <Button onClick={onClose}>{translate('common.close')}</Button></div></>
      : <ImportPicker key={machine} machine={machine} label={label} busy={busy} setBusy={setBusy} onClose={onClose} picker={picker}>{children}</ImportPicker>}
  </div>;
});

function useImportPage(machine: string, filter: Filter, query: string, limit: number, paused: boolean) {
  const reading = useReplica(available, paused ? null : [machine, filter, query, limit]);
  const previous = useRef<{ filter: Filter; query: string; page: SessionHistoryPage } | null>(null);
  if (reading.state === 'value') previous.current = { filter, query, page: reading.value.page };
  const page = previous.current?.filter === filter && previous.current.query === query ? previous.current.page : null;
  const failure = refreshFailure(reading);
  const rows = page?.rows.flatMap(row => row.local && row.status === 'not-imported' ? [row.local] : []);
  const more = reading.state === 'value' && reading.value.page.matched > limit;
  return { page, reading, failure, rows, more };
}

function ImportPicker({ machine, label, busy, setBusy, onClose, children, picker }: {
  picker: ReactNode; children: ReactNode;
  machine: string; label: string; busy: boolean; setBusy: (value: boolean) => void; onClose: () => void;
}) {
  const { translate } = useSessionMessages();
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const query = useDebounce(search.trim(), 180);
  const [limit, setLimit] = useState(batch);
  const [preview, setPreview] = useState<LocalSessionRow | null>(null);
  const [selected, setSelected] = useState(new Map<string, LocalSessionRow>());
  const [done, setDone] = useState(0);
  const [results, setResults] = useState<ImportOutcome[] | null>(null);
  const { page, reading, failure, rows, more } = useImportPage(machine, filter, query, limit, !!results || busy);
  const source = resolveImportSource(machine, remoteHostsStore.device(machine)?.directTerminal === true);
  const describe = (error: unknown, kind: 'list' | 'preview' | 'import') => describeImportFailure(error, source, label, kind, translate);
  const togglePreview = () => {
    if (!preview) return;
    const next = new Map(selected);
    if (!next.delete(preview.filePath)) next.set(preview.filePath, preview);
    setSelected(next);
    setPreview(null);
  };
  // A refresh can remove an item while its checkbox is selected.
  const picked = rows?.filter(row => selected.has(row.filePath)) ?? [];
  const submit = async () => {
    if (busy || !picked.length || query !== search.trim()) return;
    setBusy(true);
    try {
      setResults(await runImport(source, picked, setDone, error => describe(error, 'import')));
    } finally {
      setBusy(false);
    }
  };
  if (results) return <><DialogHeader><DialogTitle>{translate('sessionHistory.import')}</DialogTitle></DialogHeader>
    <div className="min-h-0 flex-1 overflow-y-auto p-5"><ImportSummary outcomes={results} /></div><DialogFooter>
    <Button onClick={onClose}>{translate('common.close')}</Button>
  </DialogFooter></>;
  if (busy) return <p className="m-auto" role="status">{translate('sessionImport.progress', { count: done, total: selected.size })}</p>;
  const folder = preview?.cwd?.split(/[\\/]/).filter(Boolean).at(-1);
  return <>
    {preview && <>
      <DialogHeader className="pb-4">
        <Button autoFocus size="icon" variant="ghost" aria-label={translate('common.back')} onClick={() => setPreview(null)}>
          <ArrowLeft aria-hidden />
        </Button>
        <div className="grid min-w-0 flex-1 gap-1">
          <DialogTitle className="truncate text-left text-nowrap" title={preview.title}>{preview.title}</DialogTitle>
          <span className="truncate text-xs text-foreground-muted" title={preview.cwd ?? undefined}>
            {[LOCAL_SESSION_ENGINE_LABEL[preview.engine], label, folder].filter(Boolean).join(' · ')}
          </span>
        </div>
      </DialogHeader>
      <div className="min-h-0 flex-1 border-y border-border">
        <SessionPreviewPane session={preview} source={source} describeError={error => describe(error, 'preview')} />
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
      <SearchInput containerClassName="min-w-0 flex-1 bg-[var(--input-bg)]" autoFocus value={search} placeholder={translate('sessionImport.find')} aria-label={translate('sessionImport.find')}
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
        <Button disabled={!picked.length || query !== search.trim()} onClick={submit}>{translate('sessionHistory.import')} ({picked.length})</Button>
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
