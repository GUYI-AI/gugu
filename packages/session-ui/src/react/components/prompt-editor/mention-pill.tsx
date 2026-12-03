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
import { X, Sparkles } from '../../../icons'
import { FileMark } from '../../../file-mark';
import type { MentionAttrs } from './serialize';
import type { MentionKind } from './types';
import * as styles from './mention-pill.css';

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
  const isFile = !isParticipant && kind === 'file';
  const isSkill = isFile && /[\\/]SKILL\.md$/.test(label);
  const title = isAgent || isFile
    ? (attrs.title?.trim() || name)
    : null;
  return { label, name, kind, role, engine, isParticipant, isFile, isSkill, title };
}

// ── Component ─────────────────────────────────────────────────────────────────

export function MentionPill({ node, deleteNode }: NodeViewProps) {
  const attrs = node.attrs as Partial<MentionAttrs>;
  const { label, name, kind, role, engine, isParticipant, isFile, isSkill, title } = mentionDisplayOf(attrs);
  const pending = attrs.pending === true;
  // A file's place stays whole and the name gives way, as in the sent message (`fileLabelParts`).
  const { name: pillName, place } = isFile ? fileLabelParts(name) : { name, place: '' };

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
    <NodeViewWrapper as="span" className={cx('mention-pill-wrapper', styles.pillWrapper)}>
      <span
        contentEditable={false}
        className={cx(
          styles.pill,
          isFile ? undefined : styles.pillPlain,
          isSkill && styles.skillPill,
          pending && styles.pillPending,
        )}
        data-skill-reference={isSkill ? label : undefined}
        data-mention-id={attrs.id}
        data-mention-kind={kind}
        data-mention-role={role ?? undefined}
        data-mention-engine={engine ?? undefined}
        data-mention-title={title ?? undefined}
        data-mention-pending={pending || undefined}
        title={title ?? undefined}
      >
        {/* File icon area — relative so the ✕ overlay is positioned inside it. Participant pills have no ✕:
            like Slack / Discord they are one token, removed whole by Backspace / Delete. */}
        {isFile && (
          <span className={styles.pillIconArea}>
            {isSkill ? <Sparkles style={{ width: 12, height: 12 }} /> : <FileMark name={pillName} size={12} ink />}
            {removeBtn}
          </span>
        )}
        {/* Display name */}
        <span className={styles.pillName}>{isParticipant || kind === 'custom' ? '@' : ''}{pillName}</span>
        {place && <span className={styles.pillPlace}>{place}</span>}
        {attrs.annotation && <small data-mention-annotation="" className={styles.pillAnnotation}>{String(attrs.annotation)}</small>}
      </span>
    </NodeViewWrapper>
  );
}
