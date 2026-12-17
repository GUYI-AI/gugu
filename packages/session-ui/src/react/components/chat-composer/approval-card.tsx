/**
 * ApprovalCard — a pending agent request, drawn in the composer's place while it waits (the input is hidden, not
 * unmounted, so a draft survives). One request at a time; the phone shows how many wait. It wears the composer's own
 * shell, the notice band's title and the shared Button / Textarea / Text, so it looks like the input it stands in for.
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
import { Textarea } from '@session-ui/react/primitives/textarea';
import { Text } from '@session-ui/react/primitives/typography/Text';
import { useMessages } from '../../localization/message-provider';
import { composerShell, noticeBandHeader, noticeBandTitle } from './chat-composer.css';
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
  /** The command or change, monospace; scrolls past a few lines. */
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

export function ApprovalCard({
  request, queueCount = 1, mobile = false, agentName, draftHeld = false, onResolve, onStop, className,
}: ApprovalCardProps) {
  const { translate } = useMessages();
  const cardRef = React.useRef<HTMLDivElement>(null);
  const primaryRef = React.useRef<HTMLButtonElement>(null);
  const noteRef = React.useRef<HTMLTextAreaElement>(null);
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  // A standing "always deny" is not offered: a refusal is per request, with words when the person has any.
  const refusal = request.options.find((o) => o.kind === 'reject_once');
  const options = refusal ? request.options.filter((o) => o.kind !== 'reject_always') : request.options;
  const noting = !!refusal && note.trim().length > 0;
  const size = mobile ? 'base' : 'sm';

  React.useEffect(() => {
    setNote('');
    setBusy(false);
    const active = document.activeElement;
    // Never take focus from another part of the window (a find bar, another pane); only from the composer it replaced.
    if (active && active !== document.body && !cardRef.current?.closest('[data-slot="composer"]')?.contains(active)) return;
    (draftHeld ? cardRef.current : primaryRef.current)?.focus();
  }, [request.requestId]);

  const answer = (optionId: string, words?: string) => {
    if (busy) return;
    setBusy(true);
    void Promise.resolve(onResolve(optionId, words)).finally(() => setBusy(false));
  };
  const sendNote = () => { if (refusal && noting) answer(refusal.optionId, note.trim()); };

  const onCardKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) return event.preventDefault();
    if (event.key === 'Escape' && onStop) { event.preventDefault(); return onStop(); }
    // The first Tab from the card lands on the default answer, not on the ✕.
    if (event.key === 'Tab' && !event.shiftKey && event.target === cardRef.current) {
      event.preventDefault(); return primaryRef.current?.focus();
    }
    if (refusal && !draftHeld && event.target !== noteRef.current && startsNote(event)) noteRef.current?.focus();
  };

  const onNoteKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) sendNote();
    } else if (event.key === 'Escape' && note) {
      event.preventDefault(); event.stopPropagation(); setNote('');
    }
  };

  const notePlaceholder = () => agentName
    ? translate('composer.approvalNotePlaceholder', { agent: agentName })
    : translate('composer.approvalNoteGeneric');
  const hint = (key: string) => !mobile && <kbd className={styles.hint} aria-hidden>{key}</kbd>;
  const answers = noting ? [
    !mobile && (
      <Button key="cancel" variant="ghost" size="sm" onClick={() => setNote('')}>
        {translate('common.cancel')}{hint('Esc')}
      </Button>
    ),
    <Button key="send" data-approval="deny-and-send" variant="primary" size={size} disabled={busy} onClick={sendNote}>
      {translate('composer.approvalDenyAndSend')}
    </Button>,
  ] : (mobile ? options : [...options].reverse()).map((o) => (
    <Button key={o.optionId} ref={o === options[0] ? primaryRef : undefined} data-approval="option" data-option-kind={o.kind}
      variant={o === options[0] ? 'primary' : mobile ? 'secondary' : 'ghost'}
      tone={mobile && o.kind.startsWith('reject_') ? 'destructive' : 'neutral'}
      size={size} disabled={busy} onClick={() => answer(o.optionId)}>
      {o.label ?? o.name}{o === options[0] && hint('↵')}
    </Button>
  ));

  return (
    <div ref={cardRef} tabIndex={-1} role="group" aria-label={request.title} data-slot="composer-permission-request" data-composer-top-band="permission"
      data-mobile={mobile || undefined} className={cx(composerShell(), styles.card, className)} onKeyDown={onCardKeyDown}>
      <div className={cx(noticeBandHeader, styles.header)}>
        <span className={cx(noticeBandTitle, styles.title)}><ShieldAlertIcon className={styles.icon} aria-hidden />{request.title}</span>
        {mobile && queueCount > 1 && (
          <Text tone="muted">{translate('composer.queuePosition', { current: 1, total: queueCount })}</Text>
        )}
        {!mobile && onStop && (
          <span className={styles.firstLine}>
            <Button variant="ghost" size="sm" icon aria-label={translate('composer.stopGeneration')} onClick={onStop}>
              <XIcon aria-hidden />
            </Button>
          </span>
        )}
      </div>
      {request.description && <Text as="p" tone="muted" className={styles.prose}>{request.description}</Text>}
      {request.detail && (
        <Text as="pre" variant="code" data-slot="approval-detail" className={styles.detail}
          style={{ maxHeight: `${(mobile ? 4 : 3) * 1.5 + 0.75}em` }}>{request.detail}</Text>
      )}
      <div className={styles.footer}>
        {refusal && (
          <Textarea ref={noteRef} rows={1} size="sm" bare value={note} disabled={busy} className={styles.note}
            placeholder={notePlaceholder()}
            onChange={(event) => setNote(event.target.value)} onKeyDown={onNoteKeyDown} />
        )}
        <div className={styles.answers}>{answers}</div>
      </div>
      {mobile && onStop && !noting && (
        <Button variant="ghost" size="base" onClick={onStop}>{translate('composer.stopGeneration')}</Button>
      )}
    </div>
  );
}

// Space activates a focused button; a regular character starts a note.
function startsNote(event: React.KeyboardEvent<HTMLDivElement>) {
  return event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey
    && !(event.key === ' ' && event.target instanceof HTMLButtonElement);
}
