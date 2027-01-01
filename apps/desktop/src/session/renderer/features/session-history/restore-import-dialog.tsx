import './restore-import-dialog.css';
import { lazy, Suspense, useState } from 'react';
import type { BaseModalProps } from '@renderer/lib/modal/modal-provider';
import { DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog';
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
const Import = lazy(() => import('../session-import/agent-import-dialog'));
const Restore = lazy(() => import('./archived-agents-dialog'));

export function RestoreImportDialog({ onClose }: Pick<BaseModalProps, 'onClose'>) {
  const { translate } = useSessionMessages();
  const [tab, setTab] = useState<'restore' | 'import'>('restore');
  const header = (
    <DialogHeader className="pb-3">
      <DialogTitle className="sr-only">{translate('sessionImport.restoreOrImport')}</DialogTitle>
      <SegmentedTabs<'restore' | 'import'> ariaLabel={translate('sessionImport.restoreOrImport')} value={tab} onChange={setTab}
        items={[
          { value: 'restore', label: translate('sessionHistory.restore'), testId: 'restore-import-tab-restore' },
          { value: 'import', label: translate('sessionHistory.import'), testId: 'restore-import-tab-import' },
        ]} />
    </DialogHeader>
  );
  return <div className="flex min-h-0 flex-col overflow-hidden" data-testid="restore-import-dialog">
    <Suspense fallback={<div className="flex flex-1 items-center justify-center"><LoadingIndicator size="inline" /></div>}>
      {tab === 'restore' ? <Restore>{header}</Restore> : <Import onClose={onClose}>{header}</Import>}
    </Suspense>
  </div>;
}
