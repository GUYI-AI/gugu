import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { StripHover } from '@/components/notice-strip-hover';

const { hover } = vi.hoisted(() => ({ hover: vi.fn() }));
vi.mock('@/lib/notices', () => ({ setNoticeStripHovered: hover }));

it('releases the notice timer on a matching touch click without pointerup', () => {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const activate = vi.fn(), end = vi.fn();
  const emit = (target: EventTarget, type: string, pointerId: number, detail = 0) =>
    target.dispatchEvent(new PointerEvent(type, { pointerId, pointerType: type === 'click' ? 'mouse' : 'touch', isPrimary: true, detail, bubbles: true }));
  try {
    flushSync(() => root.render(<StripHover toasterId="toast" endTouchRef={{ current: end }}><button onClick={activate}>Undo</button></StripHover>));
    const button = container.querySelector('button')!;
    emit(button, 'pointerdown', 7);
    expect(hover).toHaveBeenLastCalledWith('toast', true);
    emit(button, 'click', 99, 1);
    emit(button, 'click', 7);
    expect(hover).toHaveBeenLastCalledWith('toast', true);
    expect(activate).toHaveBeenCalledTimes(2);
    expect(end).not.toHaveBeenCalled();
    emit(button, 'click', 7, 1);
    expect(activate).toHaveBeenCalledTimes(3);
    expect(end).toHaveBeenCalledTimes(1);
    expect(hover).toHaveBeenLastCalledWith('toast', false);
  } finally {
    root.unmount();
    container.remove();
  }
});
