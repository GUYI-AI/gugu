import type { BaseModalProps } from '@renderer/lib/modal/modal-provider';
import { Ask } from '@/components/ui/Ask';
import { Button } from '@/components/ui/Button';
import { DialogTitle } from '@renderer/lib/ui/dialog';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

type UnsavedChangesDialogResult = 'save' | 'discard';

type UnsavedChangesDialogArgs = {
  fileName: string;
};

type Props = BaseModalProps<UnsavedChangesDialogResult> & UnsavedChangesDialogArgs;

export function UnsavedChangesDialog({ fileName, onSuccess }: Props) {
  const { translate } = useSessionMessages();
  return (
    <Ask
      title={<DialogTitle className="gg-askbox-title">{translate('session.unsavedChangesTitle', { name: fileName })}</DialogTitle>}
      actions={<>
        <Button onClick={() => onSuccess('discard')}>{translate('session.unsavedChangesDiscard')}</Button>
        <Button variant="primary" onClick={() => onSuccess('save')}>{translate('common.save')}</Button>
      </>}
    />
  );
}
