/**
 * @@@page-copy - What a copy or cut in the page takes, as a string, without touching the clipboard of the computer the
 * page is on. The page hears `copy` or `cut` first and may name its own text; otherwise it is the selection. A password is
 * never taken. A selection longer than `most` comes back as `null`, and a cut leaves it where it is.
 */
export function pageCopyScript(cut: boolean, most: number): string {
  return `(() => {
    let element = document.activeElement;
    for (;;) {
      const inner = element?.shadowRoot?.activeElement ?? element?.contentDocument?.activeElement;
      if (!inner) break;
      element = inner;
    }
    const at = element?.ownerDocument ?? document;
    const data = new DataTransfer();
    const event = new ClipboardEvent('${cut ? 'cut' : 'copy'}', { clipboardData: data, bubbles: true, cancelable: true, composed: true });
    const target = element && element !== at.body ? element : at.getSelection()?.anchorNode?.parentElement ?? at.body;
    if (!target.dispatchEvent(event)) return data.getData('text/plain');
    let text = '';
    if (element && typeof element.value === 'string' && typeof element.selectionStart === 'number') {
      if (element.type !== 'password') text = element.value.slice(element.selectionStart, element.selectionEnd);
    } else text = String(at.getSelection() ?? '');
    if (text.length > ${most}) return null;
    ${cut ? "if (text) at.execCommand('delete');" : ''}
    return text;
  })()`;
}
