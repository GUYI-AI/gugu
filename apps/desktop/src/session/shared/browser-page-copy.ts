/**
 * The element the keyboard is on, entering the shadow roots and frames a script can. A frame it cannot enter is the
 * element itself.
 */
export const FOCUSED_ELEMENT = `(() => {
  let element = document.activeElement;
  for (;;) {
    const inner = element?.shadowRoot?.activeElement ?? element?.contentDocument?.activeElement;
    if (!inner) return element;
    element = inner;
  }
})()`;

/**
 * @@@page-copy - What a copy or cut in the page takes, as a string, without touching the clipboard of the computer the
 * page is on. The page hears `copy` or `cut` and may name its own text; otherwise it is the selection. A password is
 * never taken. More than `most` comes back as `null`. A page that takes a cut itself has removed the text by the time it
 * is known, so a cut is measured as a copy first and is not made when there is more.
 */
export function pageCopyScript(cut: boolean, most: number): string {
  return `(() => {
    const element = ${FOCUSED_ELEMENT};
    const at = element?.ownerDocument ?? document;
    const target = element && element !== at.body ? element : at.getSelection()?.anchorNode?.parentElement ?? at.body;
    const selected = () => {
      if (!element || typeof element.value !== 'string' || typeof element.selectionStart !== 'number') return String(at.getSelection() ?? '');
      return element.type === 'password' ? '' : element.value.slice(element.selectionStart, element.selectionEnd);
    };
    // The text the page named for this event, or null when it left the event alone.
    const named = type => {
      const data = new DataTransfer();
      const event = new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true, composed: true });
      return target.dispatchEvent(event) ? null : data.getData('text/plain');
    };
    const copied = named('copy') ?? selected();
    if (copied.length > ${most}) return null;
    ${cut ? `const own = named('cut');
    if (own !== null) return own;
    const text = selected();
    if (text.length > ${most}) return null;
    if (text) at.execCommand('delete');
    return text;` : 'return copied;'}
  })()`;
}
