/**
 * Runs in the page's isolated world, so it must not refer to anything outside itself. `documentId` names the page's
 * current document: a navigation starts a new isolated world, so a fill can only land on the document reviewed. The one check
 * of what may be filled, for the Agent's tab on a desktop and the private page of a server (server-private-login.ts).
 */
export function pageFillScript(op: 'review' | 'fill' | 'present' | 'passwords', selectors: string[], values: string[] | undefined, documentId: string | undefined) {
  const fillTypes = ['text', 'email', 'password', 'tel', 'url', 'number'];
  const scope = globalThis as unknown as { __guguFill?: string };
  scope.__guguFill ??= Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
  if (op === 'present') return { documentId: scope.__guguFill, passwordPresent: !!document.querySelector('input[type="password"]') };
  if (window.top !== window || document.readyState === 'loading' || documentId !== undefined && documentId !== scope.__guguFill) return null;
  // What the person cannot see they cannot check: hidden or transparent (itself or around it), or where no scrolling gets to.
  const inView = (element: Element) => { const { width, height, left, top, right, bottom } = element.getBoundingClientRect();
    return width > 0 && height > 0 && right > 0 && bottom > 0 && left < innerWidth && top < innerHeight; };
  const visible = (element: Element) => {
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    if (!inView(element)) element.scrollIntoView({ block: 'center', behavior: 'instant' });
    return inView(element);
  };
  if (op === 'passwords') {
    // Those in the form of the one named: a page with sign-in and sign-up side by side has one in each.
    const { form } = document.querySelector(selectors[0]!) as HTMLInputElement;
    return { passwords: Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"]')).filter(element => element.form === form && visible(element)).length };
  }
  /** The one input a selector names, when it can be typed into. */
  const named = (selector: string) => {
    const matches = document.querySelectorAll(selector), element = matches[0];
    return matches.length === 1 && (element instanceof HTMLInputElement && fillTypes.includes(element.type) || element instanceof HTMLTextAreaElement)
      && !element.disabled && !element.readOnly ? element : null;
  };
  const targets: (HTMLInputElement | HTMLTextAreaElement)[] = [];
  for (const selector of selectors) {
    const element = named(selector);
    if (!element || targets.includes(element)) return null;
    if (!visible(element)) return { unseen: true };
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
