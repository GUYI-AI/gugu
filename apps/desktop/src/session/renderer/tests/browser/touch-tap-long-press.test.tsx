import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useLongPress } from '@/hooks/useLongPress';
import { bindMessageQuoteTouchMenu } from '@renderer/features/sessions/acp/message-quote-touch-menu';

it('does not open a long-press menu after a matching touch tap without pointerup', () => {
  vi.useFakeTimers();
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const open = vi.fn(), tap = vi.fn();
  function Trigger() {
    return <button {...useLongPress(open)} onClick={tap}>Topic</button>;
  }
  const emit = (target: EventTarget, type: string, pointerId: number, detail = 0) =>
    target.dispatchEvent(new PointerEvent(type, { pointerId, pointerType: type === 'click' ? 'mouse' : 'touch', isPrimary: true, detail, bubbles: true }));
  try {
    flushSync(() => root.render(<Trigger />));
    const button = container.querySelector('button')!;
    emit(button, 'pointerdown', 7);
    vi.advanceTimersByTime(120);
    emit(button, 'click', 7, 1);
    expect(tap).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(600);
    expect(open).not.toHaveBeenCalled();
    emit(button, 'pointerdown', 8);
    emit(button, 'click', 9, 1);
    emit(button, 'click', 8);
    vi.advanceTimersByTime(500);
    expect(open).toHaveBeenCalledTimes(1);
  } finally {
    root.unmount();
    container.remove();
    vi.useRealTimers();
  }
});

for (const target of ['shared', 'padding']) {
  it.each([
    { ending: 'only', expected: 0 },
    { ending: 'first', expected: 1 },
    { ending: 'second', expected: 0 },
  ])(`${target}: touchend without pointerup for the $ending contact`, ({ ending, expected }) => {
    vi.useFakeTimers();
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const open = vi.fn();
    function Trigger() {
      const press = useLongPress(open);
      return <div {...(target === 'shared' ? press : {})}><span /></div>;
    }
    flushSync(() => root.render(<Trigger />));
    const box = host.querySelector('div')!;
    const unbind = target === 'padding' ? bindMessageQuoteTouchMenu(box, box.querySelector('span')!, open) : undefined;
    const a = new Touch({ identifier: 101, target: box }), b = new Touch({ identifier: 102, target: box });
    function start(contact: Touch, active: Touch[], pointerId: number) {
      box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', pointerId, clientX: pointerId }));
      box.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, changedTouches: [contact], targetTouches: active, touches: active }));
    }
    try {
      start(a, [a], 7);
      if (ending !== 'only') start(b, [a, b], 8);
      const active = ending === 'only' ? [] : [ending === 'first' ? b : a];
      box.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [ending === 'second' ? b : a], targetTouches: active, touches: active }));
      vi.advanceTimersByTime(501);
      expect(open).toHaveBeenCalledTimes(expected);
      // Where the hold began; the task card's binding is also told what was held.
      if (expected) expect(open.mock.calls[0]![0]).toEqual({ x: 8, y: 0 });
    } finally {
      unbind?.();
      root.unmount();
      host.remove();
      vi.useRealTimers();
    }
  });
}
