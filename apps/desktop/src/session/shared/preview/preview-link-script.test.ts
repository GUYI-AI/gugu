// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { routeDocumentLinkClick, stripUnsafeDocumentLinks } from './preview-link-script';

afterEach(() => { document.body.replaceChildren(); });

function anchor(href: string): HTMLAnchorElement {
  const a = document.createElement('a');
  a.setAttribute('href', href);
  a.textContent = 'link';
  document.body.append(a);
  return a;
}

it('strips every href a document preview renders into the shell but http(s)/mailto and in-page bookmarks', () => {
  const kept = ['https://example.com/x', 'http://example.com/y', 'HTTPS://EXAMPLE.COM/Z', 'mailto:a@b.c', '#_Toc1'];
  const dropped = ['javascript:window.__pwned=1', ' javascript:alert(1)', 'data:text/html,<script>1</script>', 'file:///etc/passwd', 'vbscript:1', ''];
  const anchors = [...kept, ...dropped].map(anchor);

  stripUnsafeDocumentLinks(document.body);

  for (const [i, href] of kept.entries()) expect(anchors[i].getAttribute('href')).toBe(href);
  for (const a of anchors.slice(kept.length)) expect(a.hasAttribute('href')).toBe(false);
});

/** Click `node` with the handler wired the way the docx body wires it, and report what the handler did. */
function clickThrough(node: Element): { open: ReturnType<typeof vi.fn>; prevented: boolean } {
  const open = vi.fn();
  let event: MouseEvent;
  const handler = (e: Event) => routeDocumentLinkClick(e as MouseEvent, open);
  document.body.addEventListener('click', handler);
  try {
    event = new MouseEvent('click', { bubbles: true, cancelable: true });
    node.dispatchEvent(event);
  } finally {
    document.body.removeEventListener('click', handler);
  }
  return { open, prevented: event.defaultPrevented };
}

it('routes a safe link click to the host opener and cancels the shell navigation', () => {
  const result = clickThrough(anchor('https://example.com/x'));
  expect(result.open).toHaveBeenCalledWith('https://example.com/x');
  expect(result.prevented).toBe(true);
});

it('leaves an in-page bookmark to native fragment navigation and ignores clicks off any link', () => {
  const bookmark = clickThrough(anchor('#_Toc1'));
  expect(bookmark.open).not.toHaveBeenCalled();
  expect(bookmark.prevented).toBe(false);

  const span = document.createElement('span');
  document.body.append(span);
  const plain = clickThrough(span);
  expect(plain.open).not.toHaveBeenCalled();
  expect(plain.prevented).toBe(false);
});
