import { useRecordRestore } from '@/lib/messages/restoredAgents';
import { useState } from 'react';
import { observer } from 'mobx-react-lite';
import { Archive, ArrowLeft, MoreHorizontal, Trash2 } from '@/lib/icons';
import { SessionAvatar } from '@/components/session-watch/StatusGlyph';
import { DropdownMenu, MenuItem } from '@/components/ui/Menu';
import { replica, useReplica } from '@/lib/replica';
import { messageForUser } from '@/lib/userFacingError';
import { rpcOn } from '@renderer/lib/ipc';
import { toast } from '@renderer/lib/hooks/use-toast';
import { useConfirm, useSurfaceModal } from '@renderer/lib/modal/modal-surface';
import { useDebounce } from '@renderer/lib/hooks/useDebounce';
import { HistoryWindow } from './history-window';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog';
import { Button } from '@renderer/lib/ui/button';
import { SearchInput } from '@renderer/lib/ui/search-input';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { remoteHostsStore } from '../remote-hosts/remote-hosts-store';
import { restoreArchivedSession } from '../sessions/restore-session-flow';
import { machineArg } from './history-machine-arg';
import { PermanentDeleteDialog } from './permanent-delete-dialog';
import { useHistoryBulk } from './use-history-bulk';
import { useArchivedAgents, type ArchivedAgent } from './use-archived-agents';

const previews = replica({
  name: 'archivedAgentPreview',
  scope: 'account',
  networkMode: 'always',
  keep: 30_000,
  read: (_owner, machine: string, conversationId: string) =>
    rpcOn(machineArg(machine)).sessionHistory.archivedPreview(conversationId),
});

function Identity({ agent, time }: { agent: ArchivedAgent; time: string }) {
  const { translate } = useSessionMessages();
  return <>
    <SessionAvatar sessionId={agent.sessionId} agentId={agent.agentUserId} presentation={null} size={42} />
    <span className="grid min-w-0 gap-1 text-left">
      <span className="truncate text-sm font-medium" title={agent.title}>{agent.title}</span>
      <span className="truncate text-xs text-foreground-muted">{agent.device}{agent.offline && ' · ' + translate('archive.offline')} · {time}</span>
    </span>
  </>;
}

function Preview({ agent }: { agent: ArchivedAgent }) {
  const { translate, locale } = useSessionMessages();
  const read = useReplica(previews, agent.offline ? null : [agent.machine, agent.sessionId]);
  const text = agent.offline ? translate('sessionHistory.whyOffline', { device: agent.device })
    : read.state === 'unknown' ? translate('sessionImport.loading')
    : read.state === 'error' ? translate(machineArg(agent.machine) ? 'archive.remotePreviewFailed' : 'archive.previewFailed') : translate('archive.noMessages');
  const messages = read.state === 'value' ? read.value : null;
  return <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pb-5">
    <div className="flex items-center gap-3 pb-2"><Identity agent={agent} time={new Date(agent.archivedAt).toLocaleDateString(locale)} /></div>
    {!messages?.length && <p className="text-sm text-foreground-muted">{text}</p>}
    {messages?.map(message => <div key={message.id} className={'max-w-[88%] whitespace-pre-wrap rounded-xl px-4 py-3 text-sm [overflow-wrap:anywhere] ' +
      (message.mine ? 'self-end bg-primary/10' : 'self-start bg-muted')}>{message.text}</div>)}
  </div>;
}

function ArchiveList({ agents, onView, onRemove, restoreButton, more, loadMore }: {
  more: boolean;
  loadMore: () => void;
  agents: ArchivedAgent[];
  onView: (key: string) => void;
  onRemove: (agent: ArchivedAgent) => void;
  restoreButton: (agent: ArchivedAgent) => React.ReactNode;
}) {
  const { translate, locale } = useSessionMessages();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const short = new Intl.DateTimeFormat(locale, { timeStyle: 'short' });
  const date = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
  const group = (time: number) => time >= +today ? 0 : time >= +yesterday ? -1 : -2;
  return <HistoryWindow rows={agents} rowKey={agent => agent.key} more={more} loadMore={loadMore} renderRow={(agent, index) => {
    const day = group(agent.archivedAt);
    return <div key={agent.key}>
      {(!index || group(agents[index - 1]!.archivedAt) !== day) && <h3 className="px-3 pt-5 pb-1 text-xs text-foreground-muted">
        {day === -2 ? translate('archive.earlier') : relative.format(day, 'day')}
      </h3>}
      <div className="flex items-center gap-1 rounded-xl pr-1 hover:bg-row-hover" data-testid="archived-agent-row">
        <button className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-3" onClick={() => onView(agent.key)}>
          <Identity agent={agent} time={(day === -2 ? date : short).format(agent.archivedAt)} />
        </button>
        {restoreButton(agent)}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger disabled={agent.offline} aria-label={translate('common.more')} className="gg-icon-btn gg-ghost size-8">
            <MoreHorizontal size={17} />
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end">
            <MenuItem icon={<Trash2 size={15} />} onClick={() => onRemove(agent)}>{translate('sessionHistory.deleteConfirm')}</MenuItem>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      </div>
    </div>;
  }} />;
}

export default observer(function ArchivedAgentsDialog({ children }: { children: React.ReactNode }) {
  const { translate } = useSessionMessages();
  const recordRestore = useRecordRestore();
  const [query, setQuery] = useState('');
  const [selected, select] = useState<string | null>(null);
  const [removing, remove] = useState<ArchivedAgent | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const model = useArchivedAgents(translate('session.deviceLocal'), useDebounce(query.trim(), 180));
  const bulk = useHistoryBulk({ translate, labelOf: model.labelOf, isOnline: model.isOnline, refresh: model.refresh,
    sectionLabel: model.labelOf, sectionActive: () => 0, timeLabel: null, confirm: useConfirm(),
    confirmDelete: useSurfaceModal('permanentDeleteSessionsModal'), onImport: () => {}, onRestored: recordRestore, onHidden: () => {} });
  const agents = model.agents.filter(agent => !bulk.hidden.has(agent.key));
  const shown = agents.filter(agent => query.toLowerCase().split(/\s+/).every(term => [agent.title, agent.sessionId].some(value => value.toLowerCase().includes(term))));
  const current = agents.find(agent => agent.key === selected);
  const restore = async (agent: ArchivedAgent) => {
    setBusy(agent.key);
    try {
      const device = machineArg(agent.machine);
      if (device) await remoteHostsStore.syncProjects(device);
      await restoreArchivedSession({ projectId: agent.projectId, sessionId: agent.sessionId });
      recordRestore(agent);
      select(null);
      toast({ title: translate('sessionHistory.restoredToast') });
      await model.refreshOne(agent.machine);
    } catch (error) {
      toast({ title: messageForUser(error) });
    } finally {
      setBusy(null);
    }
  };
  const restoreButton = (agent: ArchivedAgent) => <Button variant="outline" size="sm" disabled={!!busy || agent.offline}
    onClick={() => void restore(agent)}>{translate('sessionHistory.restore')}</Button>;
  return <div className="flex min-h-0 flex-col" style={{ height: 'min(680px, 85dvh)' }} data-testid="archived-agents-dialog">
    {current ? <DialogHeader className="pb-4">
      <button className="gg-icon-btn gg-ghost" aria-label={translate('common.back')} onClick={() => select(null)}><ArrowLeft size={18} /></button>
      <DialogTitle className="flex-1 text-lg">{translate('archive.preview')}</DialogTitle>
    </DialogHeader> : children}
    <div className={current ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
      <div className="px-5 pt-1"><SearchInput containerClassName="bg-[var(--input-bg)]" value={query} onChange={event => setQuery(event.target.value)}
        placeholder={translate('archive.search')} aria-label={translate('archive.search')} /></div>
      <div className="flex min-h-0 flex-1 flex-col px-3 pb-4">
        {!!shown.length && <ArchiveList more={model.more} loadMore={model.loadMore} agents={shown} onView={select} onRemove={remove} restoreButton={restoreButton} />}
        {model.failed && <div className="p-3 text-center text-xs text-foreground-muted" role="alert">
          {translate('archive.unavailable')} <Button variant="ghost" onClick={() => void model.refresh()}>{translate('common.retry')}</Button>
        </div>}
        {!shown.length && !model.failed && <div role="status" className="flex h-full flex-col items-center justify-center gap-3 text-sm text-foreground-muted">
          <Archive size={32} />{translate(model.loading ? 'sessionImport.loading' : query.trim() ? 'sessionImport.emptyNoMatch' : 'archive.empty')}
        </div>}
      </div>
    </div>
    {current && <><Preview agent={current} /><div className="flex justify-end border-t border-border px-6 py-4">{restoreButton(current)}</div></>}
    {removing && <Dialog open onOpenChange={open => { if (!open) remove(null); }}>
      <DialogContent className="sm:max-w-[400px]">
        <PermanentDeleteDialog count={1} title={translate('archive.delete', { name: removing.title })}
          description={translate('archive.body')} onClose={() => remove(null)} onSuccess={() => {
            bulk.deleteOne({ ...removing, status: 'archived', sectionKey: removing.machine });
            remove(null);
          }} />
      </DialogContent>
    </Dialog>}
  </div>;
});
