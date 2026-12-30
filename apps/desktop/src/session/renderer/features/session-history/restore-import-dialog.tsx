import { lazy, Suspense, useState } from 'react';
import type { BaseModalProps } from '@renderer/lib/modal/modal-provider';
import { DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog';
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { Folder, ArrowLeft } from '@/lib/icons';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
import type { RestoreImportTab } from './restore-import-panel';

const RestoreImportPanel = lazy(() => import('./restore-import-panel'));
const Import = lazy(() => import('../session-import/agent-import-dialog'));
const Restore = lazy(() => import('./archived-agents-dialog'));

export function RestoreImportDialog({ onClose }: Pick<BaseModalProps, 'onClose'>) {
  const { translate } = useSessionMessages();
  const [tab, setTab] = useState<RestoreImportTab>('restore');
  const [folders, setFolders] = useState(false);
  const [jobRunning, setJobRunning] = useState(false);
  const header = <>
    <DialogHeader>
      <DialogTitle>{translate('sessionImport.restoreOrImport')}</DialogTitle>
    </DialogHeader>
    <div className="flex items-center justify-between px-5 py-2">
      <SegmentedTabs<RestoreImportTab> ariaLabel={translate('sessionImport.restoreOrImport')} value={tab} onChange={setTab}
        items={[
          { value: 'restore', label: translate('sessionHistory.restore'), testId: 'restore-import-tab-restore' },
          { value: 'import', label: translate('sessionHistory.import'), testId: 'restore-import-tab-import' },
        ]} />
      <button type="button" className="flex min-w-0 items-center gap-1 text-xs text-foreground-muted hover:text-foreground" title={translate('sessionHistory.byFolder')}
        aria-label={translate('sessionHistory.byFolder')} onClick={() => setFolders(true)}><Folder size={16} /><span className="truncate">{translate('sessionHistory.byFolder')}</span></button>
    </div>
  </>;
  return <div className="flex min-h-0 flex-col overflow-hidden" data-testid="restore-import-dialog">
    <Suspense fallback={<div className="flex h-48 items-center justify-center"><LoadingIndicator size="inline" /></div>}>
      {folders ? <div className="flex flex-col overflow-hidden" style={{ height: 'min(680px, 85dvh)' }}>
        <DialogHeader>
          <button className="gg-icon-btn gg-ghost" aria-label={translate('common.back')} disabled={jobRunning} onClick={() => setFolders(false)}><ArrowLeft size={16} /></button>
          <DialogTitle>{translate('sessionHistory.byFolder')}</DialogTitle>
        </DialogHeader>
        <RestoreImportPanel onLeave={onClose} initialTab={tab} onTabChange={setTab} onBusyChange={setJobRunning} />
      </div> : tab === 'restore' ? <Restore>{header}</Restore> : <Import onClose={onClose}>{header}</Import>}
    </Suspense>
  </div>;
}
