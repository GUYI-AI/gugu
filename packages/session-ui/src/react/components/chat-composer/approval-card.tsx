/**
 * ApprovalCard — a pending agent request, drawn in the composer's place while it waits (the input is hidden, not
 * unmounted, so a draft survives). One request at a time; the phone shows how many wait.
 *
 * Interaction follows Orca's approval card:
 *  - the first option is the default: it takes focus on arrival and is the one Enter presses; a held Enter/Space
 *    (key repeat) never presses anything, only a fresh press does;
 *  - when the card replaced a composer holding an unsent draft, focus goes to the card itself, so keys typed into
 *    the draft cannot answer it;
 *  - a request that can be refused takes a note instead of a bare refusal: typing anywhere on the card moves into
 *    the note field; with words in it the only answer left is 「拒绝并发送」; Enter sends, Shift+Enter breaks the line,
 *    Esc clears; Esc on an empty note (or on the card) stops the turn.
 */

import { cx } from '@session-ui/styles/utilities/cx';
import * as React from 'react';
import { ShieldAlertIcon, XIcon } from '../../../icons';
import { Button } from '@session-ui/react/primitives/button';
import { useMessages } from '../../localization/message-provider';
import * as styles from './approval-card.css';

export type ComposerPermissionOption = {
  optionId: string;
  name: string;
  kind: string;
  /** Optional host-localized label. Provider names are kept as a fallback. */
  label?: string;
};

export type ComposerPermissionRequest = {
  requestId: string;
  /** The card's question, e.g. 「允许 Bash？」. */
  title: string;
  /** Prose explanation, when the detail does not already say it. */
  description?: string;
  /** The command or change, monospace, clamped until opened. */
  detail?: string;
  options: ComposerPermissionOption[];
};

export interface ApprovalCardProps {
  request: ComposerPermissionRequest;
  /** Pending count including this one; shown on the phone only. */
  queueCount?: number;
  mobile?: boolean;
  /** Names the agent in the note's placeholder. */
  agentName?: string;
  /** The card replaced a composer holding an unsent draft: focus the card, not an answer. */
  draftHeld?: boolean;
  /** `note`: words sent with the refusal. A returned promise keeps the card busy until it settles. */
  onResolve: (optionId: string, note?: string) => void | Promise<unknown>;
  /** Stops the turn (the header ✕, Esc, the phone's 「停止」). */
  onStop?: () => void;
  className?: string;
}

const DETAIL_LINES = { desktop: 3, mobile: 4 } as const;

export function ApprovalCard({
  request, queueCount = 1, mobile = false, agentName, draftHeld = false, onResolve, onStop, className,
}: ApprovalCardProps) {
  const { translate } = useMessages();
  const cardRef = React.useRef<HTMLDivElement>(null);
  const primaryRef = React.useRef<HTMLButtonElement>(null);
  const noteRef = React.useRef<HTMLTextAreaElement>(null);
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState<string | null>(null);
  // A standing "always deny" is not offered: a refusal is per request, with words when the person has any.
  const options = request.options.some((o) => o.kind === 'reject_once')
    ? request.options.filter((o) => o.kind !== 'reject_always')
    : request.options;
  const refusal = options.find((o) => o.kind === 'reject_once');
  const noting = !!refusal && note.trim().length > 0;

  React.useEffect(() => {
    setNote('');
    setBusy(null);
    const active = document.activeElement;
    const composer = cardRef.current?.closest('[data-slot="composer"]');
    // Never take focus from another part of the window (a find bar, another pane); only from the composer it replaced.
    if (active && active !== document.body && !composer?.contains(active)) return;
    (draftHeld ? cardRef.current : primaryRef.current)?.focus();
  }, [request.requestId]);

  const answer = (optionId: string, words?: string) => {
    if (busy) return;
    setBusy(optionId);
    void Promise.resolve(onResolve(optionId, words)).finally(() => setBusy(null));
  };
  const sendNote = () => {
    if (refusal && noting) answer(refusal.optionId, note.trim());
  };

  const onCardKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); return; }
    if (event.key === 'Escape' && onStop) { event.preventDefault(); onStop(); return; }
    // The first Tab from the card lands on the default answer, not on the ✕.
    if (event.key === 'Tab' && !event.shiftKey && event.target === cardRef.current) {
      event.preventDefault(); primaryRef.current?.focus(); return;
    }
    const printable = event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
    if (printable && refusal && !draftHeld && event.target !== noteRef.current) noteRef.current?.focus();
  };

  const onNoteKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) sendNote();
      return;
    }
    if (event.key === 'Escape' && note) {
      event.preventDefault(); event.stopPropagation(); setNote('');
    }
  };

  const label = (o: ComposerPermissionOption) => o.label ?? o.name;
  const optionButtons = noting ? null : options.map((o, index) => (
    <Button
      key={o.optionId}
      ref={index === 0 ? primaryRef : undefined}
      data-approval="option"
      data-option-kind={o.kind}
      variant={index === 0 ? 'primary' : mobile ? 'secondary' : 'ghost'}
      tone={mobile && o.kind.startsWith('reject_') ? 'destructive' : 'neutral'}
      size={mobile ? 'base' : 'sm'}
      disabled={!!busy}
      className={cx(mobile && styles.mobileOption)}
      onClick={() => answer(o.optionId)}
    >
      {label(o)}
      {index === 0 && !mobile && <kbd className={styles.enterHint} aria-hidden>↵</kbd>}
    </Button>
  ));

  return (
    <div
      ref={cardRef}
      tabIndex={-1}
      role="group"
      aria-label={request.title}
      data-slot="composer-permission-request"
      data-mobile={mobile || undefined}
      className={cx(styles.card, className)}
      onKeyDown={onCardKeyDown}
    >
      <div className={styles.header}>
        <ShieldAlertIcon className={styles.headerIcon} aria-hidden />
        <span className={styles.title}>{request.title}</span>
        {mobile && queueCount > 1 && (
          <span className={styles.counter}>{translate('composer.queuePosition', { current: 1, total: queueCount })}</span>
        )}
        {!mobile && onStop && (
          <Button variant="ghost" size="sm" icon aria-label={translate('composer.approvalStop')} onClick={onStop}>
            <XIcon aria-hidden />
          </Button>
        )}
      </div>
      <div className={styles.body}>
        {request.description && <p className={styles.description}>{request.description}</p>}
        {request.detail && <ApprovalDetail key={request.requestId} text={request.detail} lines={mobile ? DETAIL_LINES.mobile : DETAIL_LINES.desktop} />}
      </div>
      <ApprovalFooter mobile={mobile} noting={noting} busy={!!busy} onStop={onStop} onSendNote={sendNote}
        onCancelNote={() => setNote('')} optionButtons={optionButtons}
        note={refusal ? (
          <textarea
            ref={noteRef}
            data-slot="approval-note"
            rows={1}
            value={note}
            disabled={!!busy}
            placeholder={translate('composer.approvalNotePlaceholder', { agent: agentName ?? 'agent' })}
            className={styles.note}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={onNoteKeyDown}
          />
        ) : null} />
    </div>
  );
}

/** The note field, then the answers (or, with words in the note, 「拒绝并发送」), then the phone's 「停止」. */
function ApprovalFooter({ mobile, noting, busy, note, optionButtons, onSendNote, onCancelNote, onStop }: {
  mobile: boolean;
  noting: boolean;
  busy: boolean;
  note: React.ReactNode;
  optionButtons: React.ReactNode[] | null;
  onSendNote: () => void;
  onCancelNote: () => void;
  onStop?: () => void;
}) {
  const { translate } = useMessages();
  return (
    <div className={cx(styles.footer, mobile && styles.footerMobile)}>
      {note}
      <div className={cx(styles.actions, mobile && styles.actionsMobile)}>
        {noting ? (
          <>
            {!mobile && (
              <Button variant="ghost" size="sm" aria-label={translate('composer.approvalCancelNote')} onClick={onCancelNote}>
                {translate('composer.approvalCancelNote')} <kbd className={styles.enterHint} aria-hidden>Esc</kbd>
              </Button>
            )}
            <Button data-approval="deny-and-send" variant="primary" size={mobile ? 'base' : 'sm'} disabled={busy}
              className={cx(mobile && styles.mobileOption)} onClick={onSendNote}>
              {translate('composer.approvalDenyAndSend')}
            </Button>
          </>
        ) : mobile ? optionButtons : [...(optionButtons ?? [])].reverse()}
      </div>
      {mobile && onStop && !noting && (
        <Button variant="ghost" size="base" className={styles.mobileStop} onClick={onStop}>
          {translate('composer.approvalStop')}
        </Button>
      )}
    </div>
  );
}

/** The command or change: clamped to a few lines, with 「详情」 only when the clamp cuts something off. */
function ApprovalDetail({ text, lines }: { text: string; lines: number }) {
  const { translate } = useMessages();
  const ref = React.useRef<HTMLPreElement>(null);
  const [open, setOpen] = React.useState(false);
  const [clipped, setClipped] = React.useState(false);
  React.useLayoutEffect(() => {
    const node = ref.current;
    if (!node || open) return;
    const measure = () => setClipped(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [text, open]);
  return (
    <div className={styles.detailWrap}>
      <pre ref={ref} data-slot="approval-detail" className={cx(styles.detail, open && styles.detailOpen)}
        style={open ? undefined : { WebkitLineClamp: lines }}>{text}</pre>
      {(clipped || open) && (
        <Button variant="ghost" size="link" aria-expanded={open} className={styles.detailToggle} onClick={() => setOpen(!open)}>
          {translate(open ? 'composer.approvalHideDetails' : 'composer.approvalDetails')}
        </Button>
      )}
    </div>
  );
}
