// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { expect, it, vi } from 'vitest';
import { imeHold } from './ime-hold';

it('renews the composition window on DOM updates and keeps the final input held until it can be read', () => {
  vi.useFakeTimers();
  const view = new EditorView({ parent: document.body });
  const release = vi.fn();
  const engage = vi.fn(() => release);
  const hold = imeHold(view, engage);
  try {
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart'));
    vi.advanceTimersByTime(2_900);
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionupdate'));
    vi.advanceTimersByTime(200);
    expect(engage).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();

    view.contentDOM.dispatchEvent(new CompositionEvent('compositionend'));
    vi.advanceTimersByTime(150);
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(release).toHaveBeenCalledTimes(1);

  } finally {
    hold.destroy();
    view.destroy();
    vi.useRealTimers();
  }
  view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart'));
  expect(engage).toHaveBeenCalledTimes(1);
});

it.each(['DOM', 'EditContext'] as const)('releases a keyboard hold when the viewport grows on the %s path', (path) => {
  vi.stubGlobal('innerHeight', 800);
  const view = new EditorView({ parent: document.body });
  if (path === 'EditContext') Object.defineProperty(view.contentDOM, 'editContext', { value: new EventTarget() });
  view.focus();
  const release = vi.fn();
  const engage = vi.fn(() => release);
  const hold = imeHold(view, engage, { keyboardSession: true });
  try {
    vi.stubGlobal('innerHeight', 400);
    window.dispatchEvent(new Event('resize'));
    if (path === 'EditContext') {
      expect(engage).not.toHaveBeenCalled();
      hold.pin();
    }
    expect(engage).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    vi.stubGlobal('innerHeight', 800);
    window.dispatchEvent(new Event('resize'));
    expect(release).toHaveBeenCalledTimes(1);
  } finally {
    hold.destroy();
    view.destroy();
    vi.unstubAllGlobals();
  }
});
