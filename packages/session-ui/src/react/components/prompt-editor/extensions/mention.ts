/**
 * @ mention extension.
 *
 * Produces atomic inline `mention` nodes with attrs { id, label, name, kind, role, engine, title, pending }.
 *  - `id`    – stable identifier (e.g. file path).
 *  - `label` – full-path text serialized as `@label` in clipboard/plain text.
 *  - `name`  – short display name shown inside the pill (basename by default).
 *  - `kind`  – semantic category (file | issue | symbol | custom).
 *
 * The pill visual is rendered by MentionPill via ReactNodeViewRenderer.
 * Serializes to `@label` for bare-safe labels, or `@"label"` for file mentions
 * whose path contains spaces or other characters outside the tokenizer's char class.
 *
 * The actual popup rendering is handled externally via the `suggestion.render`
 * callback injected by PromptEditor.
 */

import { Mention as TipTapMention } from '@tiptap/extension-mention';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { SuggestionOptions } from '@tiptap/suggestion';
import { MentionPill } from '../mention-pill';
import { serializeMentionLabel, type MentionAttrs } from '../serialize';
import type { MentionItem } from '../types';

export function buildMentionExtension(
  // Selected = MentionItem: `command` gets the picked item. TipTap's configure() expects its narrower
  // built-in MentionNodeAttrs there, so the spread below widens to the default SuggestionOptions.
  suggestion: Partial<SuggestionOptions<MentionItem, MentionItem>>
) {
  return TipTapMention.extend({
    name: 'mention',
    inline: true,
    group: 'inline',
    atom: true,
    addAttributes() {
      return {
        id: { default: null },
        label: { default: null },
        name: { default: null },
        kind: { default: 'custom' },
        role: { default: null },
        engine: { default: null },
        title: { default: null },
        pending: { default: false },
        annotation: { default: null },
      };
    },
    addNodeView() {
      return ReactNodeViewRenderer(
        MentionPill,
        { as: 'span' }
      );
    },
  }).configure({
    HTMLAttributes: { class: 'mention-chip' },
    // Backspace removes the whole pill (❌ TipTap's default turns it back into a bare「@」).
    deleteTriggerWithBackspace: true,
    renderText({ node }) {
      const label = (node.attrs as MentionAttrs).label ?? (node.attrs as MentionAttrs).id ?? '';
      const name = (node.attrs as MentionAttrs).name;
      return serializeMentionLabel(label, (node.attrs as MentionAttrs).kind, name);
    },
    renderHTML({ node }) {
      const label = (node.attrs as MentionAttrs).label ?? (node.attrs as MentionAttrs).id ?? '';
      const name = (node.attrs as MentionAttrs).name;
      return [
        'span',
        {
          'data-type': 'mention',
          'data-id': (node.attrs as MentionAttrs).id,
          'data-label': (node.attrs as MentionAttrs).label,
          'data-name': (node.attrs as MentionAttrs).name ?? '',
          'data-kind': (node.attrs as MentionAttrs).kind,
          'data-title': (node.attrs as MentionAttrs).title ?? '',
          class: 'mention-chip',
        },
        serializeMentionLabel(label, (node.attrs as MentionAttrs).kind, name),
      ];
    },
    // Widen to the default SuggestionOptions to bypass the MentionNodeAttrs constraint;
    // we control the attrs shape.
    suggestion: {
      char: '@',
      allowSpaces: false,
      ...(suggestion as Partial<SuggestionOptions>),
    },
  });
}
