/**
 * 通知条（`data-slot="composer-notice"`）。从 `index.tsx` 拆出来（#4981 A1，理由见 `composer-options.ts` 顶部）。
 */
import { cx } from '@session-ui/styles/utilities/cx';
import { CircleAlert, X } from '../../../icons';
import { useMessages } from '../../localization/message-provider';
import * as styles from './chat-composer.css';
import type { ComposerNotice } from './composer-options';

export function NoticeBand({ notice }: { notice: ComposerNotice }) {
  const { translate } = useMessages();
  return (
    <div data-slot="composer-notice" className={styles.noticeBand({ variant: notice.variant })}>
      <div className={styles.noticeBandBody}>
        <div className={styles.noticeBandHeader}>
          <CircleAlert style={{ width: '0.875rem', height: '0.875rem', flexShrink: 0 }} />
          {notice.title && <p className={styles.noticeBandTitle}>{notice.title}</p>}
        </div>
        <p
          className={cx(styles.noticeBandMessage, notice.title && styles.noticeBandMessageIndented)}
        >
          {notice.message}
        </p>
      </div>
      {notice.onDismiss && (
        <button
          type="button"
          aria-label={translate('composer.dismissNotice')}
          onClick={notice.onDismiss}
          className={styles.noticeDismiss}
        >
          <X style={{ width: '0.875rem', height: '0.875rem' }} />
        </button>
      )}
    </div>
  );
}
