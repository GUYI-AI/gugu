import { expect, it, vi } from 'vitest';
import { bindMessageQuoteTouchMenu } from '@renderer/features/sessions/acp/message-quote-touch-menu';

it('does not open a reply menu after a completed tap on message padding', () => {
  vi.useFakeTimers();
  const bubble = document.body.appendChild(document.createElement('div'));
  const text = bubble.appendChild(document.createElement('span'));
  const open = vi.fn();
  const unbind = bindMessageQuoteTouchMenu(bubble, text, open);
  try {
    bubble.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', pointerId: 7, bubbles: true }));
    vi.advanceTimersByTime(120);
    bubble.dispatchEvent(new PointerEvent('click', { pointerType: 'mouse', detail: 1, pointerId: 7, bubbles: true }));
    vi.advanceTimersByTime(600);
    expect(open).not.toHaveBeenCalled();
    bubble.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', pointerId: 8, bubbles: true }));
    bubble.dispatchEvent(new PointerEvent('click', { pointerType: 'mouse', detail: 1, pointerId: 9, bubbles: true }));
    vi.advanceTimersByTime(500);
    expect(open).toHaveBeenCalledTimes(1);
  } finally {
    unbind();
    bubble.remove();
    vi.useRealTimers();
  }
});
