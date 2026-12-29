import { useEffect, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { replica, refreshFailure, retryOf, useReplica } from '@/lib/replica';
import { rpcOn } from '@renderer/lib/ipc';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@renderer/lib/ui/dialog';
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
  keep: () => 0,
  read: async (_owner, machine: string, filter: Filter, query: string, limit: number): Promise<SessionHistoryPage> =>
    rpcOn(machineArg(machine)).sessionHistory.list({
      source: filter === 'all' ? undefined : filter, status: 'not-imported',
      mode: 'fresh', hydrateBudgetMs: 800, sort: 'updated', query, limit,
    }),
  refreshEvery: page => page?.local?.pending ? 500 : false,
});

function SessionChoices({ rows, selected, setSelected, preview }: {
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
    {rows.map((row, index) => {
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
    })}
  </>;
}

export default observer(function AgentImportDialog({ onClose }: { onClose: () => void }) {
  const { translate } = useSessionMessages();
  useEffect(() => remoteHostsStore.start(), []);
  const [machine, setMachine] = useState<string>(LOCAL_IMPORT_DEVICE);
  const [busy, setBusy] = useState(false);
  const choices = importDeviceChoices(translate('session.deviceLocal'), [...remoteHostsStore.hosts.values()].map(host => host.device));
  const { device, blocked } = importDeviceState(machine, choices);
  useWakeCloudOnce(machine, device?.cloudComputer === 'asleep' ? 'asleep' : 'other');
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="flex h-[min(680px,85vh)] flex-col gap-3 overflow-hidden p-5 sm:max-w-xl" data-testid="agent-import-dialog">
      <DialogHeader><DialogTitle>{translate('sessionImport.agents')}</DialogTitle></DialogHeader>
      {(choices.length > 1 || !device) && <Select value={machine} disabled={busy}
        onValueChange={value => { if (value) setMachine(value); }}>
        <SelectTrigger className="max-w-full self-start" aria-label={translate('sessionHistory.machineFilter')}>
          <SelectValue>{device?.label ?? translate('sessionHistory.localUnavailable')}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {choices.map(choice => <SelectItem value={choice.id} key={choice.id}>{choice.label}</SelectItem>)}
        </SelectContent>
      </Select>}
      {blocked && !busy ? <><p role="alert">{translate('sessionImport.remoteUnreachable', { device: device?.label ?? machine })}</p>
          <Button onClick={onClose}>{translate('common.close')}</Button></>
        : <ImportPicker key={machine} machine={machine} label={device?.label ?? machine} busy={busy} setBusy={setBusy} onClose={onClose} />}
    </DialogContent>
  </Dialog>;
});

function ImportPicker({ machine, label, busy, setBusy, onClose }: {
  machine: string; label: string; busy: boolean; setBusy: (busy: boolean) => void; onClose: () => void;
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
  const reading = useReplica(available, results || busy ? null : [machine, filter, query, limit]);
  const page = reading.state === 'value' ? reading.value : null;
  const failure = refreshFailure(reading);
  const rows = page?.rows.flatMap(row => row.local && row.status === 'not-imported' ? [row.local] : []) ?? [];
  const source = resolveImportSource(machine, remoteHostsStore.device(machine)?.directTerminal === true);
  const describe = (error: unknown, kind: 'list' | 'preview' | 'import') => describeImportFailure(error, source, label, kind, translate);
  const togglePreview = () => {
    if (!preview) return;
    const next = new Map(selected);
    if (!next.delete(preview.filePath)) next.set(preview.filePath, preview);
    setSelected(next);
    setPreview(null);
  };
  const submit = async () => {
    if (busy || !selected.size) return;
    setBusy(true);
    try {
      setResults(await runImport(source, [...selected.values()], setDone, error => describe(error, 'import')));
    } finally {
      setBusy(false);
    }
  };
  if (results) return <><ImportSummary outcomes={results} /><DialogFooter>
    <Button onClick={onClose}>{translate('common.close')}</Button>
  </DialogFooter></>;
  if (busy) return <p role="status">{translate('sessionImport.progress', { count: done, total: selected.size })}</p>;
  return <>
    {preview ? <>
      <Button className="self-start" variant="ghost" onClick={() => setPreview(null)}>{translate('common.back')}</Button>
      <div className="min-h-0 flex-1"><SessionPreviewPane session={preview} source={source} describeError={error => describe(error, 'preview')} /></div>
    </> : <>
      <SearchInput containerClassName="bg-[var(--input-bg)]" autoFocus value={search} placeholder={translate('sessionImport.find')} aria-label={translate('sessionImport.find')}
        onChange={event => { setSearch(event.target.value); setLimit(batch); }} />
      <div className="flex gap-1">{engines.map(engine =>
        <Button key={engine} size="sm" variant={filter === engine ? 'outline' : 'ghost'} aria-pressed={filter === engine}
          onClick={() => { setFilter(engine); setLimit(batch); }}>
          {engine === 'all' ? translate('globalSearch.facet.all') : LOCAL_SESSION_ENGINE_LABEL[engine]}
        </Button>)}</div>
      <div className="min-h-0 flex-1 overflow-y-auto" key={filter + query}>
        {failure || page?.local?.codexUnavailable ? <div role="alert">
          {failure ? describe(failure, 'list') : translate('sessionImport.error.codexIndexUnreadable')}
          <Button variant="ghost" onClick={retryOf(reading)}>{translate('common.retry')}</Button>
        </div> : null}
        {!!rows.length && <SessionChoices rows={rows} selected={selected} setSelected={setSelected} preview={setPreview} />}
        {page && page.matched > limit && <Button variant="ghost" onClick={() => setLimit(limit + batch)}>{translate('sessionImport.more')}</Button>}
        <ListStatus page={page} searching={!!query || filter !== 'all'} failed={!!failure} />
      </div>
    </>}
    <DialogFooter>
      {preview ? <Button onClick={togglePreview}>
        {translate(selected.has(preview.filePath) ? 'sessionImport.unpick' : 'sessionImport.pick')}
      </Button> : <>
        <Button variant="ghost" onClick={onClose}>{translate('common.cancel')}</Button>
        <Button disabled={!selected.size} onClick={submit}>{translate('sessionHistory.import')} ({selected.size})</Button>
      </>}
    </DialogFooter>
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
