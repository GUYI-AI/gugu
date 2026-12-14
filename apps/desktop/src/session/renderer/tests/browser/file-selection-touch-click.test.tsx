import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { FileTextContent } from '@/components/preview/FileTextContent';
import '@renderer/lib/stores/app-state';

function emit(target: EventTarget, type: string, pointerId: number, detail = 0) {
  target.dispatchEvent(new PointerEvent(type, { pointerId, pointerType: type === 'click' ? 'mouse' : 'touch', isPrimary: true, detail, bubbles: true }));
}
const selector = '.gugu-selection-menu [data-file-selection-action="copy"]';
const twoFrames = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

it('makes the Markdown selection available after touch and a click without pointerup', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const file = { name: 'lesson.md', target: '/fixture/lesson.md' };
  try {
    await act(async () => root.render(<FileTextContent content="Compute exactly once" kind="markdown"
      selectable={{ conversation: { kind: 'chat', chatId: 'fixture' }, file, sends: true, cite: vi.fn() }} />));
    const line = host.querySelector('[data-file-cite] p')!;
    const selection = window.getSelection()!;
    const range = document.createRange();
    const word = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode()!;
    range.setStart(word, 0);
    range.setEnd(word, 7);
    await act(async () => {
      emit(line, 'pointerdown', 7);
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      await twoFrames();
    });
    expect(document.querySelector(selector)).toBeNull();
    await act(async () => { emit(line, 'click', 8, 1); await twoFrames(); });
    expect(document.querySelector(selector)).toBeNull();
    await act(async () => { emit(line, 'click', 7, 1); await twoFrames(); });
    expect(document.querySelector(selector)).not.toBeNull();
    expect(selection.toString()).toBe('Compute');
  } finally {
    window.getSelection()?.removeAllRanges();
    await act(async () => root.unmount());
    host.remove();
  }
});
