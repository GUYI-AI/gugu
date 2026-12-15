// @vitest-environment jsdom
import { destroyCodeMirror } from '../../../../../tests/support/destroyCodeMirror';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Awareness, applyAwarenessUpdate } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { loadPage, until } from './fake-file-service';

/**
 * The person's other pages on the same file — a pop-out, the page the file was shown in before, kept hidden for the way
 * back — are the person, not someone else (@@@own-pages): neither in `presence.others` nor drawn as a cursor in the
 * bound editor. Someone else is both.
 */

type TextFile = { text: string; presence: { self: { id: string }; others: { id: string; userId: string }[]; set(state: unknown): void } };

beforeAll(() => {
  // jsdom lays nothing out: the editor's measuring reads empty rects.
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});

function setShown(shown: boolean): void {
  Object.defineProperty(document, 'visibilityState', { value: shown ? 'visible' : 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

/** What the file service holds of this page's presence, from every awareness frame the page sent. */
function sentState(frames: Uint8Array[], clientId: number): unknown {
  const seen = new Awareness(new Y.Doc());
  for (const frame of frames) applyAwarenessUpdate(seen, frame, 'service');
  const state = seen.getStates().get(clientId) ?? null;
  seen.destroy();
  return state;
}

afterEach(() => {
  setShown(true);
  destroyCodeMirror(document);
  document.body.replaceChildren();
});

describe("presence: the person's other pages are not someone else", () => {
  it('lists and draws only the other person', async () => {
    const { open, service } = await loadPage<TextFile>('text');
    service.write('item-1@1', 'hello');
    const file = await open();
    await until(() => file.text === 'hello');
    const { codemirror: cm, bindCodemirror } = await import('./codemirror-entry');
    const view = new cm.EditorView({ parent: document.body, extensions: [cm.minimalSetup] });
    const unbind = bindCodemirror(view, file);
    const text = service.docOf('item-1@1').getText('content');
    const at = (index: number) => {
      const position = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, index));
      return { anchor: position, head: position };
    };
    // The same person's other page (as the service stamps it: a bare uuid made `user:` by the runtime), and someone else.
    service.presence('item-1@1', 901, { user: { id: 'a', name: 'A', color: '#a0a' }, cursor: at(2) });
    service.presence('item-1@1', 902, { user: { id: 'user:b', name: 'B', color: '#0a0' }, cursor: at(4) });
    await until(() => file.presence.others.length > 0 && view.dom.querySelectorAll('.cm-ySelectionCaret').length > 0);
    expect(file.presence.others.map((peer) => peer.userId)).toEqual(['user:b']);
    expect([...view.dom.querySelectorAll<HTMLElement>('.cm-ySelectionInfo')].map((info) => info.textContent)).toEqual(['B']);
    unbind();
  });

  it('a person with the file open in two pages is one row, the page they moved in last', async () => {
    const { open, service } = await loadPage<TextFile>('text');
    const file = await open();
    service.presence('item-1@1', 903, { user: { id: 'user:b', name: 'B', color: '#0a0' } });
    await new Promise((resolve) => setTimeout(resolve, 5));
    service.presence('item-1@1', 904, { user: { id: 'user:b', name: 'B', color: '#0a0' }, s: 'typing' });
    await until(() => file.presence.others.some((peer) => peer.id === '904'));
    expect(file.presence.others.map((peer) => peer.id)).toEqual(['904']);
  });
});

describe('presence: a page nobody sees is nobody here (@@@presence-shown)', () => {
  it('goes when the page is hidden, comes back with what the App set when it is shown', async () => {
    const { open, service } = await loadPage<TextFile>('text');
    const file = await open();
    const me = Number(file.presence.self.id);
    await until(() => sentState(service.awareness, me) !== null);
    setShown(false);
    // Not a null state: the file service would not pass a removal on.
    await until(() => JSON.stringify(sentState(service.awareness, me)) === '{"hidden":true}');
    file.presence.set({ at: 3 });
    expect(sentState(service.awareness, me)).toEqual({ hidden: true });
    setShown(true);
    await until(() => (sentState(service.awareness, me) as { s?: unknown }).s !== undefined);
    expect(sentState(service.awareness, me)).toEqual({ user: { id: 'user:a', name: 'A', color: '' }, s: { at: 3 } });
  });

  it("someone else's hidden page is not someone here", async () => {
    const { open, service } = await loadPage<TextFile>('text');
    const file = await open();
    service.presence('item-1@1', 905, { user: { id: 'user:c', name: 'C', color: '#00a' }, hidden: true });
    service.presence('item-1@1', 906, { user: { id: 'user:b', name: 'B', color: '#0a0' } });
    await until(() => file.presence.others.length > 0);
    expect(file.presence.others.map((peer) => peer.userId)).toEqual(['user:b']);
  });
});
