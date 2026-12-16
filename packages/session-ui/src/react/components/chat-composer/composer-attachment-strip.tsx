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
  photoOption?: ReactNode;
};

const readyPhoto = (attachment: ComposerAttachment) => attachment.kind === 'image' && !!attachment.previewUrl && (attachment.state ?? 'done') === 'done';

/** Routine waiting belongs with the files being prepared, inside the composer. */
export function ComposerAttachmentStrip({ attachments, status, extra, photoOption, ...actions }: Props) {
  const { translate } = useMessages();
  if (attachments.length === 0 && !extra) return null;
  return <div data-slot="composer-attachments" data-ready-photos={!status && !extra && attachments.every(readyPhoto) || undefined} className={styles.attachmentStrip}>
    {extra}
    {attachments.map(attachment => <ComposerAttachmentChip key={attachment.id} attachment={attachment} {...actions} />)}
    {photoOption}
    {attachments.filter(attachment => attachment.state === 'error').map(attachment =>
      <div key={`error-${attachment.id}`} data-slot="composer-attachment-error" role="status" className={stripStyles.mobileError}>
        <span>{attachment.name}: {attachment.meta}</span>
        {attachment.retryable && actions.onRetry && <button type="button" className={styles.attachmentRetry}
          aria-label={`${translate('composer.retryAttachment')} ${attachment.name}`}
          onClick={() => actions.onRetry?.(attachment.id)}>{translate('composer.retryAttachment')}</button>}
      </div>)}
    {status && <span data-slot="composer-attachment-status" role="status" className={stripStyles.status}>{status}</span>}
  </div>;
}
