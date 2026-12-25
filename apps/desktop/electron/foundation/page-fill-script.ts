/**
 * Runs in the page's isolated world, so it must not refer to anything outside itself. `documentId` names the page's
 * current document: a navigation starts a new isolated world, so a fill can only land on the document reviewed. The one check
 * of what may be filled, for the Agent's tab on a desktop and the private page of a server (server-private-login.ts).
 */
export function pageFillScript(op: 'review' | 'fill' | 'present', selectors: string[], values: string[] | undefined, documentId: string | undefined) {
  const fillTypes = ['text', 'email', 'password', 'tel', 'url', 'number'];
  const scope = globalThis as unknown as { __guguFill?: string };
  scope.__guguFill ??= Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
  if (op === 'present') return { documentId: scope.__guguFill, passwordPresent: !!document.querySelector('input[type="password"]') };
  if (window.top !== window || document.readyState === 'loading' || documentId !== undefined && documentId !== scope.__guguFill) return null;
  const visible = (element: Element) => { const style = getComputedStyle(element); return element.getClientRects().length > 0 && style.visibility === 'visible' && style.display !== 'none'; };
  const targets: (HTMLInputElement | HTMLTextAreaElement)[] = [];
  for (const selector of selectors) {
    const matches = document.querySelectorAll(selector);
    const element = matches[0];
    if (matches.length !== 1 || !(element instanceof HTMLInputElement && fillTypes.includes(element.type) || element instanceof HTMLTextAreaElement)
      || element.disabled || element.readOnly || !visible(element) || targets.includes(element)) return null;
    targets.push(element);
  }
  if (op === 'review') {
    const tidy = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    return { documentId: scope.__guguFill, passwordInputs: targets.map(element => element instanceof HTMLInputElement && element.type === 'password'),
      labels: targets.map(element => tidy(element.getAttribute('aria-label')) || tidy(element.labels?.[0]?.textContent)
        || tidy(element.getAttribute('placeholder')) || tidy(element.name) || tidy(element.id)) };
  }
  if (!values || values.length !== targets.length) return null;
  targets.forEach((element, index) => {
    const setter = Object.getOwnPropertyDescriptor(element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!;
    element.focus();
    setter.call(element, values[index]);
    // Controlled inputs (React and the like) only take a value they hear about.
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  values.fill('');
  return { documentId: scope.__guguFill, filled: true };
}
