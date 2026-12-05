import type { ReactNode } from 'react';
import { useMessages } from '../../localization/message-provider';
import { ComposerAttachmentChip, type ComposerAttachmentChipProps } from './composer-attachment-chip';
import type { ComposerAttachment } from './composer-options';
import * as styles from './chat-composer.css';
import * as stripStyles from './composer-attachment-strip.css';

type Props = Pick<ComposerAttachmentChipProps, 'onView' | 'onRemove' | 'onRetry' | 'onQualityChange' | 'qualityLocked' | 'onReadOnlyChange' | 'readOnlyLocked'> & {
  attachments: ComposerAttachment[];
  status?: string;
  extra?: ReactNode;
};

/** Routine waiting belongs with the files being prepared, inside the composer. */
export function ComposerAttachmentStrip({ attachments, status, extra, ...actions }: Props) {
  const { translate } = useMessages();
  if (attachments.length === 0 && !extra) return null;
  return <div data-slot="composer-attachments" className={styles.attachmentStrip}>
    {extra}
    {attachments.map(attachment => {
      const chip = <ComposerAttachmentChip key={attachment.id} attachment={attachment} {...actions} />;
      if (!attachment.imageQuality || !actions.onQualityChange) return chip;
      // The phone tile has no room for the chip's text button, so the same action sits under the tile: a button inside
      // the picture would take taps meant for the preview.
      return <div key={attachment.id} data-slot="composer-attachment-cell" className={stripStyles.mobileCell}>
        {chip}
        <button type="button" className={stripStyles.mobileQuality} disabled={actions.qualityLocked}
          onClick={() => actions.onQualityChange?.(attachment.id)}>
          {translate(attachment.imageQuality === 'compressed' ? 'composer.sendOriginal' : 'composer.useCompressed')}
        </button>
      </div>;
    })}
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
