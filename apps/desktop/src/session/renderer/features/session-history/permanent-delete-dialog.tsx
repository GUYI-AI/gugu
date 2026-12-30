import type { BaseModalProps } from '@renderer/lib/modal/modal-provider';
import { Ask } from '@/components/ui/Ask';
import { Button } from '@/components/ui/Button';
import { DialogTitle } from '@renderer/lib/ui/dialog';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

type PermanentDeleteDialogArgs = {
  title: string;
  description: string;
};

// Start focus on the title so Enter cannot confirm permanent deletion on open.
export function PermanentDeleteDialog({ title, description, onSuccess, onClose }: PermanentDeleteDialogArgs & BaseModalProps<true>) {
  const { translate } = useSessionMessages();
  return (
    <Ask
      title={<DialogTitle data-autofocus tabIndex={-1} className="gg-askbox-title outline-none" data-testid="permanent-delete-title">
        {title}
      </DialogTitle>}
      actions={<>
        <Button onClick={onClose} data-testid="permanent-delete-cancel">{translate('common.cancel')}</Button>
        <Button variant="danger" onClick={() => onSuccess(true)} data-testid="permanent-delete-confirm">{translate('sessionHistory.deleteConfirm')}</Button>
      </>}
    >
      <p>{description}</p>
    </Ask>
  );
}
