/**
 * MentionPill
 *
 * React NodeView for the TipTap `mention` atom node. Participant targets retain
 * their @ prefix without an avatar; file targets render
 * as a real pill with a file glyph (slash-command pill treatment) — the dropped-
 * folder path reference must read as an object, and its hover ✕ lives over the
 * icon slot only, never stretched across the text:
 *
 *   [icon] [name]
 *
 * On a file pill's hover, a small ✕ button appears over the icon so the user can
 * remove it without keyboard navigation; participant pills have no ✕. The pill is
 * `contentEditable=false`, so Backspace / Delete at the node boundary deletes the
 * entire atom at once.
 */

import { fileLabelParts } from '@gugu/session-shared/markdown';
import { cx } from '@session-ui/styles/utilities/cx';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { X } from '../../../icons'
import { FileMark } from '../../../file-mark';
import { caretAfterChip } from './chip-caret';
import type { MentionAttrs } from './serialize';
import type { MentionKind } from './types';
import { LinkPillMark } from './link-pill-mark';
import * as styles from './mention-pill.css';
import '@gugu/session-shared/markdown.css';

function mentionDisplayOf(attrs: Partial<MentionAttrs>) {
  const label = attrs.label ?? attrs.id ?? '';
  const name = attrs.name ?? label;
  const kind = (attrs.kind ?? 'custom') as MentionKind;
  const role = attrs.role ?? null;
  const engine = attrs.engine?.trim() || null;
  const isParticipant = role !== null;
  const isAgent = role === 'agent';
  // A participant's role takes precedence over a stale file kind so the remove control cannot cover @name.
  // #5736 The old hover cover erased the whole file label. ❌ The ✕ may cover only the icon.
  const link = typeof attrs.linkSource === 'string';
  const mark = link ? attrs.linkMark : !isParticipant && kind === 'file' ? 'file' : null;
  const title = isAgent || mark || link
    ? (attrs.title?.trim() || name)
    : undefined;
  return { name, kind, role, engine, isParticipant, mark, link, title,
    unavailable: link && !mark ? 'true' : undefined };
}

export function MentionPill(props: NodeViewProps) {
  const { node, deleteNode } = props;
  const attrs = node.attrs as Partial<MentionAttrs>;
  const { name, kind, role, engine, isParticipant, mark, link, title, unavailable } = mentionDisplayOf(attrs);
  const pending = attrs.pending === true;
  // A file's place stays whole and the name gives way, as in the sent message (`fileLabelParts`).
  const chip = !!mark || link;
  const { name: pillName, place } = mark === 'file' ? fileLabelParts(name) : { name, place: '' };

  // Hover-x: overlaid over the icon area on pill-hover
  const removeBtn = (
    <button
      type="button"
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        deleteNode();
      }}
      aria-label={`Remove @${name}`}
      className={styles.pillRemoveBtn}
    >
      <X style={{ width: '0.625rem', height: '0.625rem' }} />
    </button>
  );

  return (
    <NodeViewWrapper as="span" className={cx('mention-pill-wrapper', styles.pillWrapper)} onMouseDown={caretAfterChip(props)}>
      <span
        contentEditable={false}
        className={cx(
          styles.pill,
          chip ? 'gg-md-mention' : styles.pillPlain,
          pending && styles.pillPending,
        )}
        data-unavailable={unavailable}
        data-link-mark={attrs.linkMark ?? undefined}
        data-mention-id={attrs.id}
        data-mention-kind={kind}
        data-mention-role={role ?? undefined}
        data-mention-engine={engine ?? undefined}
        data-mention-title={title}
        data-mention-pending={pending || undefined}
        title={title}
      >
        {/* File icon area — relative so the ✕ overlay is positioned inside it. Participant pills have no ✕:
            like Slack / Discord they are one token, removed whole by Backspace / Delete. */}
        {mark && (
          <span className="gg-md-mention-icon relative">
            {mark === 'file' ? <FileMark name={pillName} size={12} ink /> : <LinkPillMark kind={mark} />}
            {removeBtn}
          </span>
        )}
        <span className={chip ? "gg-md-mention-label" : styles.pillName}>{isParticipant || kind === 'custom' ? '@' : ''}{pillName}</span>
        {place && <span className="gg-md-mention-place">{place}</span>}
        {attrs.annotation && <small data-mention-annotation="" className={styles.pillAnnotation}>{String(attrs.annotation)}</small>}
      </span>
    </NodeViewWrapper>
  );
}
