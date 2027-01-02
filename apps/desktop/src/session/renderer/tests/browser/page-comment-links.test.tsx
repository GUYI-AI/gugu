import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { ChatComposer } from '@gugu/session-ui/react/components';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { useBrowserAnnotations, type InspectAnnotation } from '@renderer/features/browser/browser-annotations';
import { AnnotationTray } from '@renderer/features/sessions/annotations/annotation-tray';
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations';
import { HtmlPreviewSurface } from '@/components/preview/HtmlPreviewSurface';
import { browserAnnotationScript, type BrowserAnnotationTarget } from '@shared/browser-annotation';
import type { HtmlPreviewAnnotationRequest } from '@shared/preview/html-preview-annotation';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@gugu/session-ui/styles/global';
import '@gugu/session-ui/theme/theme.css';
import '@gugu/session-ui/theme/semantic.css';
import '@/styles/tokens.css';

vi.mock('@renderer/lib/ipc', () => ({
  events: { on: () => () => {} },
  rpc: { browser: { setAnnotationBrowsing: async () => ({ success: true }) } },
  rpcOn: () => ({}),
}));

let harness: ReturnType<typeof createReactHarness> | undefined;
afterEach(() => { harness?.cleanup(); harness = undefined; vi.unstubAllGlobals(); });

function BrowserPage({ sessionId, inspect, html }: { sessionId: string; inspect: InspectAnnotation; html: string }) {
  const page = useBrowserAnnotations({ conversation: { kind: 'session', sessionId }, browserId: 'tab', visible: true, available: true, inspect });
  return <>{page.toolbar}<div className="relative min-h-0 flex-1">
    <iframe title="Article" sandbox="allow-scripts" srcDoc={html} className="absolute inset-0 h-full w-full border-0" />
    {page.overlay}
  </div></>;
}

it.each(['HTML', 'browser', 'inner scroll'])('links each %s comment to its captured text and preserves screenshot numbers', async kind => {
  await page.viewport(800, 700);
  const sessionId = crypto.randomUUID();
  const send = vi.fn();
  const draft = sessionAnnotations.forSession(sessionId);
  // Run the real read-only inspection inside the sandbox. Stand in only for the native transport and capture.
  const probe = (y: number) => browserAnnotationScript({ x: 0.2, y, width: 0, height: 0 }, true);
  const html = `<!doctype html><style>body{color:#202636;background:white;font:18px/1.6 sans-serif}p{position:absolute;margin:0;left:10%;max-width:76%}</style>
    <p style="top:30%">Read the opening paragraph.</p><p style="top:60%">Discuss the last sentence.</p>
    <script>parent.postMessage({ rows: [${probe(0.32)}, ${probe(0.62)}] }, '*')</script>`;
  const rows: BrowserAnnotationTarget[] = [];
  const receive = (event: MessageEvent) => {
    if (event.source === harness?.container.querySelector('iframe')?.contentWindow && event.data?.rows) rows.push(...event.data.rows);
  };
  const png = document.createElement('canvas').toDataURL();
  let moved = false;
  const inspect: InspectAnnotation = async (query, capture) => {
    const row = rows[query.y > 0.5 ? 1 : 0]!;
    const target = { ...row, ...(moved && kind === 'inner scroll' ? { text: 'different' } : {}), ...(moved && kind === 'HTML' ? { documentTime: 1 } : {}),
      viewport: { ...row.viewport, scrollY: moved && kind === 'browser' ? 500 : 0 } };
    return { target, ...(capture ? { screenshot: png } : {}) };
  };
  vi.stubGlobal('electronAPI', {
    invoke: (_: string, request: HtmlPreviewAnnotationRequest) => inspect(request.query, request.capture),
    eventOn: () => () => {},
  });
  harness = createReactHarness();
  const root = harness.container;
  window.addEventListener('message', receive);
  try {
    await harness.render(<SessionLocalizationProvider><div className="gugu-skin" style={{ width: 760, margin: 16 }}>
      <div data-test-pane style={{ height: 446, display: 'flex', flexDirection: 'column' }}>
          {kind === 'HTML' ? <HtmlPreviewSurface url="about:blank" document={() => html} fileName="page.html" onLink={() => true}
            annotation={{ sessionId, path: 'page.html' }} /> : <BrowserPage sessionId={sessionId} inspect={inspect} html={html} />}
      </div>
      <ChatComposer canSubmit onSubmit={() => {}} attachmentExtra={<AnnotationTray conversation={{ kind: 'session', sessionId }} onSend={send} enabled />} />
    </div></SessionLocalizationProvider>);
    await until('the frame has measured both paragraphs', () => rows.length === 2);
  } finally {
    window.removeEventListener('message', receive);
  }
  const toolbar = root.querySelector<HTMLButtonElement>('button[aria-pressed]')!;
  const canvas = () => root.querySelector<HTMLElement>('[data-browser-annotation-layer]')!;
  const markers = () => root.querySelectorAll<HTMLButtonElement>('[data-annotation-marker]');
  const chips = () => root.querySelectorAll<HTMLButtonElement>('.gg-quote-locate');
  await act(async () => { await userEvent.click(toolbar); });
  for (const [i, note] of ['Opening', 'Conclusion'].entries()) {
    const y = i === 0 ? 0.32 : 0.62;
    await act(async () => { await page.elementLocator(canvas()).click({ position: { x: 145, y: Math.round(canvas().clientHeight * y) } }); });
    await until('the anchored comment box opens', () => !!root.querySelector('[data-annotation-editor]'));
    await act(async () => { await userEvent.keyboard(note + '{Enter}'); });
    await until('the page and the composer show the saved number', () => markers().length === i + 1 && chips().length === i + 1);
    expect(markers()[i]!.dataset.number).toBe(String(i + 1));
    expect(chips()[i]!.textContent).toBe(String(i + 1) + note);
  }
  expect(canvas().querySelectorAll('.gg-comment-line')).toHaveLength(2);
  const second = draft.items[1]!;
  expect(second).toMatchObject(kind === 'HTML' ? { filePath: 'page.html' } : { browserId: 'tab' });
  expect(second).toMatchObject({ kind: 'browser', number: 2, screenshot: { name: 'browser-comment-2.png' } });
  await act(async () => { await userEvent.click(toolbar); });
  expect(canvas()).toBeNull();
  await act(async () => { await userEvent.click(chips()[1]!); });
  await until('the second marker receives focus', () => document.activeElement === markers()[1]);
  await act(async () => { await userEvent.click(markers()[1]!); });
  expect(root.querySelector<HTMLTextAreaElement>('[data-annotation-editor] textarea')!.value).toBe(second.annotation);
  expect(chips()[1]!.getAttribute('aria-current')).toBe('true');
  await act(async () => { await userEvent.keyboard('{Escape}'); });
  await act(async () => { await userEvent.click(root.querySelector('.gg-quote-remove')!); });
  expect(chips()[0]!.hasAttribute('aria-current')).toBe(false);
  expect(markers()).toHaveLength(1);
  expect(chips()[0]!.textContent).toBe('2' + second.annotation);
  expect(canvas().querySelectorAll('.gg-comment-line')).toHaveLength(1);
  await act(async () => { await userEvent.click(toolbar); });
  moved = true;
  await act(async () => { await userEvent.click(chips()[0]!); });
  await until('a reload or scroll shows the saved crop instead of a stale marker', () => !!document.querySelector('[data-located] canvas'));
  expect(canvas()).toBeNull();
  await act(async () => { await userEvent.keyboard('{Escape}'); });
  await act(async () => { await userEvent.click(toolbar); });
  await until('the comment controls have reopened', () => !!canvas());
  expect(markers()).toHaveLength(0);
  // Fullscreen covers the mounted composer. Closing the menu never sends. Only acceptance clears the draft.
  root.querySelector<HTMLElement>('[data-test-pane]')!.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;background:white;z-index:3';
  const open = async () => {
    await act(async () => { await userEvent.click(root.querySelector('[data-page-comment-menu]')!); });
    await until('the dropdown offers Send comments first', () => document.querySelector('[data-browser-annotation-controls] button')?.hasAttribute('data-send-comments') === true);
    expect(document.querySelectorAll('[data-browser-annotation-controls] button')).toHaveLength(3);
  };
  await open();
  await act(async () => { await userEvent.keyboard('{Escape}'); });
  expect(send).not.toHaveBeenCalled();
  expect(draft.items).toHaveLength(1);
  expect(canvas()).not.toBeNull();
  const submit = async () => {
    await open();
    await act(async () => { await userEvent.click(document.querySelector('[data-send-comments]')!); });
    await until('the menu closes', () => !document.querySelector('[data-send-comments]'));
  };
  await submit();
  expect(send).toHaveBeenCalledTimes(1);
  expect(draft.items).toHaveLength(1);
  send.mockImplementation(() => draft.submitted(draft.items));
  await submit();
  expect(send).toHaveBeenCalledTimes(2);
  expect(chips()).toHaveLength(0);
  expect(canvas()).toBeNull();
});
