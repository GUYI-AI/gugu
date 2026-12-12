import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { HtmlPreviewSurface } from '@/components/preview/HtmlPreviewSurface';
import { HtmlPreviewFrame } from '@/components/preview/HtmlPreviewFrame';
import { registerHtmlPreview } from '@/components/preview/html-preview-registration';
import { PREVIEW_LINK_MESSAGE_TYPE, previewDocumentHtml } from '@shared/preview/preview-link-script';

const opened = vi.hoisted(() => ({ followLink: vi.fn((href: string) => href.startsWith('gugu-')), notify: vi.fn() }));
vi.mock('@/lib/guguLinks', async original => ({ ...await original<object>(), followLink: opened.followLink }));
vi.mock('@/lib/notices', async original => ({ ...await original<object>(), notify: opened.notify }));

// A preview shows HTML anyone in the chat wrote: its own script can post the link message the injected script posts.
it('opens a preview link only from a person\'s click or key in the page, not from the page\'s own script', async () => {
  const elsewhere = document.createElement('button');
  elsewhere.textContent = 'elsewhere';
  document.body.append(elsewhere);
  const container = document.createElement('div');
  container.style.cssText = 'display:flex;height:400px;position:relative';
  document.body.append(container);
  const root = createRoot(container);
  const onLink = vi.fn(() => true);
  const forged = '<script>setInterval(function(){ parent.postMessage({ type: ' + JSON.stringify(PREVIEW_LINK_MESSAGE_TYPE) + ', href: "https://forged.example/" }, "*"); }, 50);</script>';
  const url = URL.createObjectURL(new Blob([previewDocumentHtml(
    '<body style="margin:0"><a href="https://clicked.example/" style="display:block;height:100vh">link</a>' + forged + '</body>', true,
  )], { type: 'text/html' }));
  const posted: string[] = [];
  const onMessage = (event: MessageEvent) => {
    if (event.data?.type === PREVIEW_LINK_MESSAGE_TYPE) posted.push(event.data.href);
  };
  window.addEventListener('message', onMessage);
  try {
    await act(async () => root.render(<HtmlPreviewSurface fileName="page.html" url={url} onLink={onLink} />));
    const forgedSince = async (count: number) => {
      const start = posted.length;
      await vi.waitFor(() => expect(posted.slice(start).filter(href => href === 'https://forged.example/').length).toBeGreaterThan(count));
    };
    await forgedSince(5);
    expect(onLink).not.toHaveBeenCalled();

    // A click elsewhere in the app activates this window too; the page's posts right after it still open nothing.
    await userEvent.click(elsewhere);
    expect(navigator.userActivation.isActive).toBe(true);
    await forgedSince(3);
    expect(onLink).not.toHaveBeenCalled();

    // Keyboard: Tab from the host into the page's link, Enter on it.
    await userEvent.tab();
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(onLink).toHaveBeenCalledWith('https://clicked.example/'));

    elsewhere.focus();
    onLink.mockClear();
    await userEvent.click(container.querySelector('iframe')!);
    await vi.waitFor(() => expect(onLink).toHaveBeenCalledWith('https://clicked.example/'));
  } finally {
    act(() => root.unmount()); container.remove(); elsewhere.remove(); window.removeEventListener('message', onMessage);
    URL.revokeObjectURL(url);
  }
});

// #1863: a click on a link that leaves the page always lands somewhere, and an in-page anchor is the page's :target.
// The page goes in as the web and phone register it (srcdoc), the transport whose fragment navigation is on trial.
it('opens Gugu links as a chat does, says when nothing can open a link, and makes an in-page anchor the :target', async () => {
  const container = document.createElement('div');
  container.style.cssText = 'display:flex;flex-direction:column;height:400px;position:relative';
  document.body.append(container);
  const root = createRoot(container);
  const onLink = vi.fn((href: string) => href.startsWith('https:'));
  const reports: unknown[] = [];
  const onMessage = (event: MessageEvent) => { if (event.data?.type === 'anchor-report') reports.push(event.data); };
  window.addEventListener('message', onMessage);
  const show = async (body: string) => {
    await act(async () => root.render(<HtmlPreviewFrame key={body} fileName="links.html" rawContent={'<body style="margin:0">' + body + '</body>'} register={(html) => registerHtmlPreview(html)} onLink={onLink} />));
    await vi.waitFor(() => expect(container.querySelector('iframe')?.getAttribute('srcdoc')).toContain(body));
    await vi.waitFor(() => expect(container.querySelector('iframe')!.classList.contains('visible')).toBe(true));
    await userEvent.click(container.querySelector('iframe')!);
  };
  try {
    await show('<a href="gugu-chat://chat-1/message-1" style="display:block;height:100vh">message</a>');
    await vi.waitFor(() => expect(opened.followLink).toHaveBeenCalledWith('gugu-chat://chat-1/message-1'));
    expect(onLink).not.toHaveBeenCalled();

    await show('<a href="file:///tmp/a.html" style="display:block;height:100vh">file</a>');
    await vi.waitFor(() => expect(onLink).toHaveBeenCalledWith('file:///tmp/a.html'));
    await vi.waitFor(() => expect(opened.notify).toHaveBeenCalledWith(expect.objectContaining({ tier: 'error', title: expect.stringContaining('file:///tmp/a.html') })));

    await show(
      '<a href="#s" style="display:block;height:100vh">anchor</a><section id="s">open</section><style>#s{display:none}#s:target{display:block}</style>'
      + '<script>addEventListener("hashchange",function(){parent.postMessage({type:"anchor-report",hash:location.hash,shown:getComputedStyle(document.getElementById("s")).display},"*")})</script>',
    );
    await vi.waitFor(() => expect(reports).toEqual([{ type: 'anchor-report', hash: '#s', shown: 'block' }]));
  } finally {
    act(() => root.unmount()); container.remove(); window.removeEventListener('message', onMessage);
  }
});
