/**
 * @@@selection-end - A triple click, or a drag let go on the next message's edge, ends at the start of the next block with
 * none of its words selected. Copying one line then also took the hidden buttons and gaps up to there as blank lines, and
 * the message menu, finding the selection outside its bubble, copied the whole message. When the mouse is released, bring
 * such an end back to the last selected word. Editors keep their own selection.
 */
export function installSelectionEnd(): void {
  document.addEventListener('mouseup', () => {
    const selection = document.getSelection()
    if (!selection || selection.isCollapsed) return
    const copied = selection.toString()
    if (!copied.trim() || !copied.endsWith('\n')) return
    const range = selection.getRangeAt(0), { startContainer, startOffset, endContainer, endOffset } = range
    const inside = startContainer instanceof Element ? startContainer : startContainer.parentElement
    if (inside?.closest('[contenteditable]') || document.activeElement?.matches('input, textarea')) return
    const texts = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT)
    const after = endContainer.childNodes[endOffset]
    texts.currentNode = after ?? endContainer
    let text = (endContainer instanceof Text ? endContainer : (after ? null : texts.lastChild()) ?? texts.previousNode()) as Text | null
    while (text) {
      const words = text.data.slice(0, text === endContainer ? endOffset : undefined).trimEnd()
      // Text that cannot be selected (a bubble's time) is not part of what was copied.
      if (words && getComputedStyle(text.parentElement!).userSelect !== 'none') {
        // A selection made upwards keeps its moving end at the top, where Shift+arrow goes on from.
        const upwards = selection.focusNode === startContainer && selection.focusOffset === startOffset
        // Moved without clearing first, an end in a row scrolled out of view loses that row's words (content-visibility).
        selection.removeAllRanges()
        if (upwards) selection.setBaseAndExtent(text, words.length, startContainer, startOffset)
        else selection.setBaseAndExtent(startContainer, startOffset, text, words.length)
        return
      }
      text = texts.previousNode() as Text | null
    }
  }, true)
}
