import type { NodeViewProps } from '@tiptap/react';
import type { MouseEvent } from 'react';

/**
 * @@@chip-click - The caret goes right after a chip that is pressed. A chip cannot hold the caret itself, and TipTap keeps
 * the press from the editor, so without this it does nothing: on a phone, a chip as wide as the box could not be passed.
 */
export function caretAfterChip({ editor, getPos, node }: Pick<NodeViewProps, 'editor' | 'getPos' | 'node'>) {
  return (event: MouseEvent) => {
    const pos = getPos();
    if (event.button !== 0 || typeof pos !== 'number') return;
    event.preventDefault();
    editor.chain().focus().setTextSelection(pos + node.nodeSize).run();
  };
}
