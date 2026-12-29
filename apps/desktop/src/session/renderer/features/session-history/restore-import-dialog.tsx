import { lazy, Suspense } from 'react';
import type { BaseModalProps } from '@renderer/lib/modal/modal-provider';
import { DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog';
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

const RestoreImportPanel = lazy(() => import('./restore-import-panel'));

/** 「恢复 / 导入智能体」:加号菜单与归档提示条开的弹窗。高度固定,只有列表滚。 */
export function RestoreImportDialog({ onClose }: BaseModalProps) {
  const { translate } = useSessionMessages();
  return (
    <div className="flex flex-col overflow-hidden" style={{ height: 'min(680px, 85dvh)' }} data-testid="restore-import-dialog">
      <DialogHeader>
        <DialogTitle>{translate('sessionImport.restoreOrImport')}</DialogTitle>
      </DialogHeader>
      <Suspense fallback={<div className="flex flex-1 items-center justify-center"><LoadingIndicator size="inline" /></div>}>
        <RestoreImportPanel onLeave={onClose} />
      </Suspense>
    </div>
  );
}
