import { promptEditorKeys } from '../keyboard-shortcuts';
/**
 * Keymap extension:
 *  - Enter (no modifier) → submit.
 *    When a suggestion popup is active the suggestion plugin intercepts Enter
 *    first (returning `true`) so this handler only fires when no popup is open.
 *  - Shift+Enter → insert a hard break.
 *  - Mod+Enter → the host's other way to send while the agent works (queue it).
 */

import { Extension } from '@tiptap/core';
import type { SubmitChord } from '../types';

export function buildSubmitKeymap(onSubmit: (chord?: SubmitChord) => void, enterBehavior: () => 'submit' | 'newline' = () => 'submit') {
  return Extension.create({
    name: 'submitKeymap',
    addKeyboardShortcuts() {
      return {
        [promptEditorKeys.enter]: ({ editor }) => {
          if (enterBehavior() === 'newline') return editor.commands.setHardBreak();
          onSubmit();
          return true;
        },

        // The send chords, like Enter, belong to an editor that sends (its help lists them only then).
        [promptEditorKeys.alternate.replaceAll('+', '-')]: () => { if (enterBehavior() === 'newline') return false; onSubmit('alternate'); return true; },

        [promptEditorKeys.lineBreak.replace('+', '-')]: ({ editor }) => {
          editor.commands.setHardBreak();
          return true;
        },
      };
    },
  });
}
