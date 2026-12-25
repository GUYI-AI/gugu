import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { HtmlPreviewSurface } from '@/components/preview/HtmlPreviewSurface';

// A stage page writes its demo into an about:blank iframe of its own: an opaque frame cannot reach that child's document.
// Only a page at its own `gugu-preview://<id>` address keeps an origin; srcdoc and a blob: the app made would take the app's.
it.each([
  { page: 'its own gugu-preview address', url: 'gugu-preview://0123456789abcdef0123456789abcdef/stage.html?r=0', document: undefined, sandbox: 'allow-scripts allow-same-origin' },
  { page: 'a blob: the app made', url: URL.createObjectURL(new Blob(['<p>blob</p>'], { type: 'text/html' })), document: undefined, sandbox: 'allow-scripts' },
  { page: 'srcdoc', url: 'srcdoc:0', document: () => '<p>srcdoc</p>', sandbox: 'allow-scripts' },
])('a page at $page gets sandbox="$sandbox"', async ({ url, document: pageDocument, sandbox }) => {
  const container = document.createElement('div');
  container.style.cssText = 'display:flex;height:200px;position:relative';
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<HtmlPreviewSurface fileName="stage.html" url={url} document={pageDocument} onLink={() => true} />));
    expect(container.querySelector('iframe')!.getAttribute('sandbox')).toBe(sandbox);
  } finally {
    act(() => root.unmount()); container.remove();
  }
});
