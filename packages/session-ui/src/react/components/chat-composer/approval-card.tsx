/**
 * ApprovalCard — a pending agent request, drawn in the composer's place while it waits (the input is hidden, not
 * unmounted, so a draft survives). One request at a time; the phone shows how many wait. It is the one ask card
 * (`ask-card.css`): what will be done, the command or change, and a last row of words, 「no」 and one filled 「yes」 with
 * the other ways of saying yes behind its arrow.
 *
 * Interaction follows Orca's approval card:
 *  - the default answer takes focus on arrival and is the one Enter presses; a held Enter/Space (key repeat) never
 *    presses anything, only a fresh press does;
 *  - when the card replaced a composer holding an unsent draft, focus goes to the card itself, so keys typed into
 *    the draft cannot answer it;
 *  - a request that can be refused takes a note: typing anywhere on the card moves into the note field. The words go
 *    with 「拒绝」 (no way of saying yes can carry them yet, so those wait until the field is empty). Enter in the field
 *    breaks the line and never answers; Esc clears; Esc on an empty note (or on the card) stops the turn.
 */

import * as React from 'react';
import { pathPieces } from '@gugu/session-shared/ask-card';
import '@gugu/session-shared/ask-card.css';
import { AppWindow, ChevronDown, ChevronRight, FileText, KeyRound, ListChecks, Monitor, Pencil, SquareTerminal } from '../../../icons';
import { DropdownMenu } from '@session-ui/react/primitives/dropdown-menu';
import { cx } from '@session-ui/styles/utilities/cx';
import { useMessages } from '../../localization/message-provider';
import { CommandBlock } from './command-block';

export type ComposerPermissionOption = {
  optionId: string;
  name: string;
  kind: string;
  /** Optional host-localized label. Provider names are kept as a fallback. */
  label?: string;
};

/** What the request is about, as its icon says it. */
type ComposerPermissionSubject = 'command' | 'edit' | 'read' | 'plan' | 'app' | 'device' | 'secret';

export type ComposerPermissionRequest = {
  requestId: string;
  /** What will be done, one line: the agent's own sentence where it gave one. */
  title: string;
  about?: ComposerPermissionSubject;
  /** Prose explanation, when the title and detail do not already say it. */
  description?: string;
  /** The command or the files, monospace; three lines until asked for. */
  detail?: string;
  /** A file change's lines, each led by `+`, `-` or a space; opened on request. */
  diff?: readonly string[];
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
  /** False where the card is one line of a list being read (a chat): it never takes focus by itself. */
  takesFocus?: boolean;
  /** `note`: words sent with the refusal. A returned promise keeps the card busy until it settles. */
  onResolve: (optionId: string, note?: string) => void | Promise<unknown>;
  /** Stops the turn (the head's stop key, Esc). */
  onStop?: () => void;
  className?: string;
}

const ICONS = { command: SquareTerminal, edit: Pencil, read: FileText, plan: ListChecks, app: AppWindow, device: Monitor, secret: KeyRound };

/**
 * The one filled button, the refusal beside it, and what goes behind the arrow. A request whose options are all the
 * provider's own choices (none refuses) keeps them all in view; one that can only be refused has no filled button.
 */
function arrange(options: readonly ComposerPermissionOption[]) {
  // A standing "always deny" is offered only where there is no refusal for this one request.
  const once = options.find((o) => o.kind === 'reject_once');
  const offered = once ? options.filter((o) => o.kind !== 'reject_always') : options;
  const refusal = once ?? offered.find((o) => o.kind.startsWith('reject_'));
  if (!refusal) return { refusal, primary: offered[0], shown: offered.slice(1), more: [] as ComposerPermissionOption[] };
  const primary = offered.find((o) => !o.kind.startsWith('reject_'));
  return { refusal, primary, shown: [] as ComposerPermissionOption[], more: offered.filter((o) => o !== primary && o !== refusal) };
}

export function ApprovalCard({
  request, queueCount = 1, mobile = false, agentName, draftHeld = false, takesFocus = true, onResolve, onStop, className,
}: ApprovalCardProps) {
  const { translate } = useMessages();
  const cardRef = React.useRef<HTMLDivElement>(null);
  // The answer Enter presses: the filled button, or the refusal where that is all there is.
  const primaryRef = React.useRef<HTMLButtonElement>(null);
  const noteRef = React.useRef<HTMLTextAreaElement>(null);
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const choices = arrange(request.options);
  const { refusal, primary } = choices;
  // Words go with a refusal of this one request. A password that can only be refused here takes none.
  const writable = refusal?.kind === 'reject_once' && (!!primary || request.about !== 'secret');
  const noting = writable && note.trim().length > 0;
  // A newer computer may name a kind this client has not heard of.
  const Icon = ICONS[request.about ?? 'command'] ?? ICONS.command;

  React.useEffect(() => {
    setNote('');
    setBusy(false);
    if (!takesFocus) return;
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

  const onCardKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) return event.preventDefault();
    if (event.key === 'Escape' && onStop) { event.preventDefault(); return onStop(); }
    // The first Tab from the card lands on the default answer, not on what is above it.
    if (event.key === 'Tab' && !event.shiftKey && event.target === cardRef.current) {
      event.preventDefault(); return primaryRef.current?.focus();
    }
    if (writable && !draftHeld && event.target !== noteRef.current && startsNote(event)) noteRef.current?.focus();
  };

  const onNoteKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape' && note && !event.nativeEvent.isComposing) {
      event.preventDefault(); event.stopPropagation(); setNote('');
    }
  };

  const notePlaceholder = () => agentName && (!mobile || fitsPhone(agentName))
    ? translate('composer.approvalNotePlaceholder', { agent: agentName })
    : translate('composer.approvalNoteGeneric');

  return (
    <div ref={cardRef} tabIndex={-1} role="group" aria-label={request.title} data-slot="composer-permission-request" data-composer-top-band="permission"
      data-mobile={mobile || undefined} data-phone={mobile || undefined} className={cx('gg-ask', className)} onKeyDown={onCardKeyDown}>
      <div className="gg-ask-head">
        <span className="gg-ask-tile"><Icon aria-hidden /></span>
        <h3 className="gg-ask-title">{request.title}</h3>
        {mobile && queueCount > 1 && <span className="gg-ask-right">1/{queueCount}</span>}
        {onStop && <button type="button" className="gg-ask-stop" aria-label={translate('composer.stopGeneration')}
          title={translate('composer.stopGeneration')} onClick={onStop} />}
      </div>
      {request.description && <p className="gg-ask-say">{request.description}</p>}
      {request.diff?.length
        ? <Changes files={request.detail} lines={request.diff} />
        : request.detail && (request.about === 'edit'
          ? <code className="gg-ask-path" data-slot="approval-detail"><Paths text={request.detail} /></code>
          : <CommandBlock slot="approval-detail" text={request.detail} />)}
      <div className="gg-ask-foot">
        {writable
          ? <textarea ref={noteRef} rows={1} className="gg-ask-word" value={note} disabled={busy} aria-label={notePlaceholder()}
              placeholder={notePlaceholder()} onChange={(event) => setNote(event.target.value)} onKeyDown={onNoteKeyDown} />
          : <span className="gg-ask-state" />}
        <Answers choices={choices} busy={busy} noting={noting} words={note.trim()} primaryRef={primaryRef} answer={answer} />
      </div>
    </div>
  );
}

/** The right end of the last row: the refusal, the one filled button, and the other ways of saying yes behind its arrow. */
function Answers({ choices: { refusal, primary, shown, more }, busy, noting, words, primaryRef, answer }: {
  choices: ReturnType<typeof arrange>;
  busy: boolean;
  /** Words are written: only the refusal can carry them. */
  noting: boolean;
  words: string;
  primaryRef: React.RefObject<HTMLButtonElement | null>;
  answer: (optionId: string, words?: string) => void;
}) {
  const { translate } = useMessages();
  const label = (option: ComposerPermissionOption) => option.label ?? option.name;
  return (
    <div className="gg-ask-answers">
      {shown.map((o) => (
        <button key={o.optionId} type="button" className="gg-ask-btn" data-approval="option" data-option-kind={o.kind}
          disabled={busy} onClick={() => answer(o.optionId)}>{label(o)}</button>
      ))}
      {refusal && (
        <button ref={primary ? undefined : primaryRef} type="button" className="gg-ask-btn" data-approval={noting ? 'deny-and-send' : 'option'}
          data-option-kind={refusal.kind} disabled={busy} onClick={() => answer(refusal.optionId, noting ? words : undefined)}>{label(refusal)}</button>
      )}
      {primary && (
        <span className="gg-ask-pill" data-split={more.length > 0 || undefined}>
          <button ref={primaryRef} type="button" className="gg-ask-btn" data-approval="option" data-option-kind={primary.kind}
            disabled={busy || noting} onClick={() => answer(primary.optionId)}>{label(primary)}</button>
          {more.length > 0 && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger className="gg-ask-btn gg-ask-caret" aria-label={translate('composer.approvalMoreAnswers')} disabled={busy || noting}>
                <ChevronDown aria-hidden />
              </DropdownMenu.Trigger>
              <DropdownMenu.Content side="top" align="end" width="content">
                {more.map((o) => (
                  <DropdownMenu.Item key={o.optionId} data-approval="option" data-option-kind={o.kind} onClick={() => answer(o.optionId)}>
                    {label(o)}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          )}
        </span>
      )}
    </div>
  );
}

/** File paths, wrapping only after a slash (`ask-card.css`). */
function Paths({ text }: { text: string }) {
  return pathPieces(text).map((piece, index) => (piece.trim() ? <span key={index}>{piece}</span> : piece));
}

/** A file change: the files on one row, their changed lines on request. */
function Changes({ files, lines }: { files?: string; lines: readonly string[] }) {
  const { translate } = useMessages();
  const [open, setOpen] = React.useState(false);
  return (
    <details className="gg-ask-fold" data-slot="approval-detail" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <code>{files && <Paths text={files} />}</code>
        <span>{translate(open ? 'composer.approvalShowLess' : 'composer.approvalSeeChanges')}<ChevronRight aria-hidden /></span>
      </summary>
      <pre>{lines.map((line, index) => (
        <span key={index} data-change={line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : undefined}>{line}{'\n'}</span>
      ))}</pre>
    </details>
  );
}

// The phone's field holds a short name beside the two buttons (a wide character counts double); a placeholder cannot
// be ellipsised, so a longer one is left out of it.
function fitsPhone(name: string) {
  return [...name].reduce((width, char) => width + (char.charCodeAt(0) > 255 ? 2 : 1), 0) <= 8;
}

// Space activates a focused button; a regular character starts a note.
function startsNote(event: React.KeyboardEvent<HTMLDivElement>) {
  return event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey
    && !(event.key === ' ' && event.target instanceof HTMLButtonElement);
}
