/**
 * / command extension.
 *
 * Reuses the Mention node infrastructure from @tiptap/extension-mention under a
 * different node name (`slashCommand`) and trigger char (`/`).
 *
 * Behaviors (determined per-item):
 *  - 'insert'  → inserts a slashCommand atom node serialized as its command
 *                token (`/name`, or `$name` when the name carries its own sigil);
 *                with kind 'prompt', a folded prompt whose token is its text.
 *  - 'execute' → calls onCommand(item) and removes the trigger range without
 *                inserting any node.
 */

import { Mention as TipTapMention } from '@tiptap/extension-mention';
import { PluginKey } from '@tiptap/pm/state';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { SuggestionOptions } from '@tiptap/suggestion';
import { SlashCommandPill } from '../slash-command-pill';
import { mentionInsertContent } from '../serialize';
import { fallbackToken } from '../command-token';
import type { CommandItem } from '../types';
import type { CommandSuggestionItem } from '../command-query-results';

const slashCommandPluginKey = new PluginKey('slashCommand');

/** 节点上的原文;老文档(或非 ACP 调用方)没有 token 时按名字兜底。 */
function nodeToken(attrs: Record<string, unknown>): string {
  const token = attrs.token as string | null;
  if (token) return token;
  return fallbackToken((attrs.name as string | null) ?? (attrs.id as string | null) ?? '');
}

export function buildSlashCommandExtension(
  suggestion: Partial<SuggestionOptions<CommandSuggestionItem>>,
  onExecute: (item: CommandItem) => void
) {
  return TipTapMention.extend({
    name: 'slashCommand',
    addAttributes() {
      return {
        id: { default: null },
        name: { default: null },
        // 宿主算好的原文。芯片显示与序列化都只读它 —— 见 `CommandItem.token`。
        token: { default: null },
        // `prompt`: a folded prompt (`CommandItem.kind`); none: a command chip.
        kind: { default: null },
      };
    },
    addNodeView() {
      return ReactNodeViewRenderer(SlashCommandPill, { as: 'span' });
    },
  }).configure({
    HTMLAttributes: { class: 'slash-command-chip' },
    renderText({ node }) {
      return nodeToken(node.attrs);
    },
    renderHTML({ node }) {
      return [
        'span',
        {
          'data-type': 'slash-command',
          'data-id': node.attrs.id as string,
          'data-name': node.attrs.name as string,
          class: 'slash-command-chip',
        },
        nodeToken(node.attrs),
      ];
    },
    suggestion: {
      char: '/',
      allowSpaces: false,
      // A command starts a whitespace-delimited token; slashes inside paths are text.
      // TipTap escapes each prefix as a literal character (since 3.35), so these are the
      // spaces themselves: a typed space, or the no-break space a trailing space becomes.
      allowedPrefixes: [' ', '\u00a0'],
      startOfLine: false,
      pluginKey: slashCommandPluginKey,
      // Wrap the command handler so 'execute' items don't insert a node.
      command({ editor, range, props }) {
        // TipTap types `props` as MentionNodeAttrs; cast to CommandItem since we control what gets passed.
        const item = props as unknown as CommandSuggestionItem;
        if (!('id' in item)) return;
        if (item.behavior === 'execute') {
          if (!item.keepQuery) editor.chain().focus().deleteRange(range).run();
          onExecute(item);
        } else if (item.fileReference) {
          editor
            .chain()
            .focus()
            .deleteRange(range)
            .insertContentAt(range.from, mentionInsertContent(item.fileReference))
            .run();
        } else {
          editor
            .chain()
            .focus()
            .deleteRange(range)
            .insertContentAt(range.from, [
              {
                type: 'slashCommand',
                attrs: {
                  id: item.id,
                  name: item.name ?? item.id,
                  token: item.token ?? fallbackToken(item.name ?? item.id),
                  kind: item.kind ?? null,
                },
              },
              { type: 'text', text: ' ' },
            ])
            .run();
        }
      },
      ...(suggestion as Partial<SuggestionOptions>),
    },
  });
}
