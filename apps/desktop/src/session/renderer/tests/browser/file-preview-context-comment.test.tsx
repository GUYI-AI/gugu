import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { MessageFilePreviewPanel } from '@/components/chat/MessageFilePreviewPanel';
import { bindFileViewerMenu } from '@/components/preview/file-viewer-menu';
import { htmlSelectionRect } from '@/components/preview/html-preview-selection';
import { FILE_VIEWER_MENU_EVENT, fileViewerMenuItems, type FileViewerMenuRequest } from '@shared/preview/file-viewer-menu';
import { previewDocumentHtml } from '@shared/preview/preview-link-script';
import { SelectionLineLayer } from '@renderer/features/sessions/annotations/selection-line';
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations';
import { hostCatalog } from '../../../../../shared/host-localization';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@gugu/session-ui/styles/global';
import '@gugu/session-ui/theme/theme.css';
import '@gugu/session-ui/theme/semantic.css';
import '@/styles/tokens.css';
// project-selectors / open-web-link read the store through app-state-ref, which app-state binds when it loads;
// this test loaded app-state only through them, so load it here as before.
import '@renderer/lib/stores/app-state';

let host: HTMLElement;
let root: Root;
afterEach(async () => {
  document.getSelection()?.removeAllRanges();
  await act(async () => root?.unmount());
  host?.remove();
});

it.each(['markdown', 'html'] as const)('opens the numbered draft editor from the %s viewer snapshot', async (kind) => {
  await page.viewport(960, 700);
  const conversation = { kind: 'chat', chatId: crypto.randomUUID() } as const;
  const fileName = kind === 'html' ? 'notes.html' : 'notes.md';
  const file = { name: fileName, target: `/home/task/${fileName}` };
  const draft = sessionAnnotations.forConversation(conversation);
  const words = 'Selected words';
  const content = kind === 'html' ? '<p id="picked">Selected words</p><script>document.addEventListener("click",()=>{const range=document.createRange();range.selectNodeContents(document.getElementById("picked"));getSelection().removeAllRanges();getSelection().addRange(range)})</script>' : words;
  const registerHtml = async (html: string) => ({ ok: true as const, url: 'about:blank', document: () => previewDocumentHtml(html), update: async () => 'about:blank', release: () => {} });
  const quote = vi.fn();
  host = document.createElement('div');
  host.className = 'gugu-skin';
  Object.assign(host.style, { position: 'absolute', left: '330px', top: '90px', width: '480px', height: '430px' });
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<><MessageFilePreviewPanel fill kind={kind} content={content} loading={false} onClose={() => {}}
    file={{ fileName, mimeType: kind === 'html' ? 'text/html' : 'text/markdown', sizeBytes: content.length }}
    registerHtml={registerHtml} viewerRef={element => element ? bindFileViewerMenu(element, () => ({ quote }), error => { throw error; }) : undefined}
    selectable={{ conversation, file, sends: true, cite: vi.fn() }} /><SelectionLineLayer /></>));
  const viewer = host.querySelector('aside')!;
  const request: FileViewerMenuRequest = { action: 'snapshot', requestId: crypto.randomUUID(), selection: { text: words } };
  if (kind === 'html') {
    await until('the sandboxed iframe renders', () => !!host.querySelector('iframe'));
    const frame = host.querySelector('iframe')!;
    const box = frame.getBoundingClientRect();
    await page.elementLocator(frame).click();
    await until('the selection arrives from the sandbox', () => !!htmlSelectionRect(frame, words));
    request.htmlSelectionPoint = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    expect(document.querySelector('.gugu-selection-menu')).toBeNull();
  } else {
    const range = document.createRange();
    range.selectNodeContents(host.querySelector('[data-file-cite] p')!);
    document.getSelection()?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    await until('Markdown selection still opens the floating menu', () => !!document.querySelector('.gugu-selection-menu [data-file-selection-action="send"]'));
  }
  const dispatch = (detail: FileViewerMenuRequest) => viewer.dispatchEvent(new CustomEvent(FILE_VIEWER_MENU_EVENT, { detail }));
  dispatch(request);
  expect(request.commentable).toBe(true);
  const items = fileViewerMenuItems(request, hostCatalog('en-US').fileViewerMenu, action => {
    if (action !== 'copy') dispatch({ ...request, action });
  });
  const comment = items.find(item => item.type !== 'separator' && item.id === 'comment-selection');
  expect(comment?.type).not.toBe('separator');
  await act(async () => { if (comment?.type !== 'separator') await comment?.click?.(); });
  const editor = () => document.querySelector('[data-annotation-editor]');
  await until('the numbered editor opens', () => editor()?.textContent?.includes('1') ?? false);
  await act(async () => { await userEvent.keyboard('Check the selected words{Enter}'); });
  await until('the file comment joins the draft', () => draft.items.length === 1);
  expect(draft.items[0]).toMatchObject({ kind: 'file', file, text: words, annotation: 'Check the selected words', places: kind === 'html' ? [] : [{ at: { lines: '1' } }] });
  expect(quote).not.toHaveBeenCalled();
  draft.clear();
});
