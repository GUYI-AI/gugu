import type { ReactNode } from 'react';
import { useMessages } from '../../localization/message-provider';
import { ComposerAttachmentChip, type ComposerAttachmentChipProps } from './composer-attachment-chip';
import type { ComposerAttachment } from './composer-options';
import * as styles from './chat-composer.css';
import * as stripStyles from './composer-attachment-strip.css';

type Props = Pick<ComposerAttachmentChipProps, 'onView' | 'onRemove' | 'onRetry' | 'onReadOnlyChange' | 'readOnlyLocked' | 'removeIcon'> & {
  attachments: ComposerAttachment[];
  status?: string;
  extra?: ReactNode;
};

/** Routine waiting belongs with the files being prepared, inside the composer. */
export function ComposerAttachmentStrip({ attachments, status, extra, ...actions }: Props) {
  const { translate } = useMessages();
  if (attachments.length === 0 && !extra) return null;
  const failed = attachments.filter(attachment => attachment.state === 'error');
  const generic = translate('composer.attachmentUploadFailed');
  return <div data-slot="composer-attachments" className={styles.attachmentStrip}>
    {extra}
    {attachments.length > 0 && <div data-slot="composer-attachment-files" className={stripStyles.files}>
      {attachments.map(attachment => <ComposerAttachmentChip key={attachment.id} attachment={attachment} {...actions} />)}
    </div>}
    {failed.map(attachment =>
      <div key={`error-${attachment.id}`} data-slot="composer-attachment-error" data-generic={attachment.meta === generic || undefined} role="status" className={stripStyles.error}>
        <span>{translate('composer.attachmentError', { name: attachment.name, status: attachment.meta ?? generic })}</span>
        {attachment.retryable && actions.onRetry && <button type="button" className={stripStyles.errorRetry}
          aria-label={`${translate('composer.retryAttachment')} ${attachment.name}`}
          onClick={() => actions.onRetry?.(attachment.id)}>{translate('composer.retryAttachment')}</button>}
      </div>)}
    {status && <span data-slot="composer-attachment-status" role="status" className={stripStyles.status}>{status}</span>}
  </div>;
}
