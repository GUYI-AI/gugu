import { expect, it } from 'vitest';
import { selectionMenuApi } from '@/session/app-runtime/selection-menu';
import type { GuguHost } from '@/session/app-runtime/host';

function emit(target: EventTarget, type: string, pointerId: number, detail = 0) {
  target.dispatchEvent(new PointerEvent(type, { pointerId, pointerType: type === 'click' ? 'mouse' : 'touch', isPrimary: true, detail, bubbles: true }));
}
const selector = '.gugu-selection-menu [data-file-selection-action="copy"]';

it('makes the Files App selection available after a matching touch click without pointerup', () => {
  const host = document.body.appendChild(document.createElement('div'));
  const api = selectionMenuApi({} as GuguHost);
  const file = { id: 'fixture-file' };
  const show = () => api.show({ file, places: [], text: 'exactly', rect: { x: 40, y: 40, width: 60, height: 14 } });
  try {
    api.remember(file, [{ id: 'copy', label: 'Copy' }]);
    show();
    expect(document.querySelector(selector)).not.toBeNull();
    emit(host, 'pointerdown', 7);
    show();
    emit(host, 'click', 8, 1);
    expect(document.querySelector(selector)).toBeNull();
    emit(host, 'click', 7, 1);
    expect(document.querySelector(selector)).not.toBeNull();
  } finally {
    api.show(null);
    host.remove();
  }
});
