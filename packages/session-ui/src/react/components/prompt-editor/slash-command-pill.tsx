/**
 * SlashCommandPill
 *
 * React NodeView for the TipTap `slashCommand` atom node. Renders as an inline
 * pill containing the command name prefixed with its own sigil:
 *
 *   [/] [name]     ← bare ACP name
 *   [$] [name]     ← a name that carries its own sigil (codex skills)
 *
 * 前缀符号是从 `token` 首字符切出来的，与序列化读的是同一个字符串 —— 界面上写着 `$foo`、
 * 发出去却是 `/foo` 是这块最容易出的那种谎。
 *
 * On hover a small ✕ button appears so the user can remove the command without
 * keyboard navigation. Matches the visual treatment of MentionPill.
 *
 * A saved prompt (kind `prompt`, owner 11-07「就是一段纯文本, 在输入框里有一个比较好看的折叠的 style」) is drawn
 * folded instead: its title over the first lines of its text. A click unfolds it into that text, in place, to edit.
 */

import { cx } from '@session-ui/styles/utilities/cx';
import { caretAfterChip } from './chip-caret';
import { fallbackToken, splitToken } from './command-token';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { X } from '../../../icons'
import React from 'react';
import * as styles from './mention-pill.css';

/** Plain text as the editor's paragraphs: one per line. */
export function plainTextInsertContent(text: string) {
  return text.split(/\r?\n/).map((line) => ({
    type: 'paragraph',
    ...(line.length > 0 ? { content: [{ type: 'text', text: line }] } : {}),
  }));
}

type SlashCommandAttrs = { id?: string | null; name?: string | null; token?: string | null; kind?: 'prompt' | null };

function FoldedPrompt({ node, editor, getPos }: NodeViewProps) {
  const { id, name, token } = node.attrs as SlashCommandAttrs;
  const text = token ?? '';
  const unfold = () => {
    const pos = getPos();
    if (typeof pos !== 'number') return;
    editor.chain().focus().insertContentAt({ from: pos, to: pos + node.nodeSize }, plainTextInsertContent(text)).run();
  };
  return (
    <NodeViewWrapper
      as="span"
      contentEditable={false}
      role="button"
      tabIndex={0}
      aria-label={`${name}: ${text}`}
      className={styles.foldedPrompt}
      data-folded-prompt={id}
      onMouseDown={(event: React.MouseEvent) => {
        event.preventDefault();
        unfold();
      }}
      onKeyDown={(event: React.KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        unfold();
      }}
    >
      <span className={styles.foldedPromptTitle}>{name}</span>
      <span className={styles.foldedPromptText}>{text}</span>
    </NodeViewWrapper>
  );
}

export function SlashCommandPill(props: NodeViewProps) {
  const { deleteNode } = props;
  const { id, kind, name, token } = props.node.attrs as SlashCommandAttrs;
  if (kind === 'prompt') return <FoldedPrompt {...props} />;
  const { sigil, label } = splitToken(token ?? fallbackToken(name ?? id ?? ''));

  return (
    <NodeViewWrapper as="span" className={cx('slash-command-pill-wrapper', styles.pillWrapper)} onMouseDown={caretAfterChip(props)}>
      <span
        contentEditable={false}
        className={styles.pill}
        data-slash-command-id={id}
      >
        {/* Slash prefix area — relative so the ✕ overlay is positioned inside it */}
        <span className={styles.pillIconArea} aria-hidden="true">
          <span className={styles.pillSigil}>{sigil}</span>
          {/* Hover-x: overlaid over the prefix on pill-hover */}
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              deleteNode();
            }}
            aria-label={`Remove ${sigil}${label}`}
            className={styles.pillRemoveBtn}
          >
            <X style={{ width: '0.625rem', height: '0.625rem' }} />
          </button>
        </span>
        <span className={styles.pillName}>{label}</span>
      </span>
    </NodeViewWrapper>
  );
}
