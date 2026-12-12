import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useLongPress } from '@/hooks/useLongPress';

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
