import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Draft } from '@shared/core/editor/draft';
import { DRAFT_KEEP_MS, unsavedDraft } from './unsaved-draft';

/** The one record of a file, as its machine keeps it. */
function record(kept: Draft | null = null) {
  const held = { kept };
  const store = {
    get: vi.fn(async () => held.kept),
    put: vi.fn(async (text: string, base: string) => { held.kept = { text, base }; }),
    clear: vi.fn(async () => { held.kept = null; }),
  };
  return { held, store };
}

/** An editor of that file: its text and the file it stands on. */
function editor(store: ReturnType<typeof record>['store'], disk = 'a\n') {
  const file = { text: disk, disk };
  const onError = vi.fn();
  const draft = unsavedDraft({ store, onError, state: () => (file.text === file.disk ? null : { text: file.text, base: file.disk }) });
  return {
    file, draft, onError,
    type(text: string) { file.text = text; draft.changed(); },
    async open() { file.text = await draft.restore(file.disk); },
  };
}

const later = (ms = DRAFT_KEEP_MS) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('unsaved text kept for after a quit', () => {
  it('is not written over by what is typed after a read of it failed', async () => {
    const { held, store } = record({ text: 'never saved\n', base: 'a\n' });
    store.get.mockRejectedValueOnce(new Error('offline'));
    const one = editor(store);
    await one.open();
    one.type('typed after\n');
    await later();
    expect(held.kept?.text).toBe('never saved\n');
  });

  it('is kept as usual after a failed read where there was none to lose', async () => {
    const { held, store } = record();
    store.get.mockRejectedValueOnce(new Error('offline'));
    const one = editor(store);
    await one.open();
    one.type('typed after\n');
    await later();
    expect(held.kept?.text).toBe('typed after\n');
  });

  it('is written while typing goes on without a pause', async () => {
    const { held, store } = record();
    const one = editor(store);
    for (let i = 1; i <= 20; i++) {
      one.type('x'.repeat(i));
      await later(100);
    }
    expect(store.put.mock.calls.length).toBeGreaterThanOrEqual(3);
    await later();
    expect(held.kept).toEqual({ text: 'x'.repeat(20), base: 'a\n' });
  });

  it('has one write on its way at a time, and what changed meanwhile follows it', async () => {
    const { held, store } = record();
    let finish!: () => void;
    store.put.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    const one = editor(store);
    one.type('first\n');
    await later();
    one.type('second\n');
    await later();
    expect(store.put).toHaveBeenCalledOnce();
    finish();
    await later(0);
    expect(held.kept?.text).toBe('second\n');
  });

  it('is dropped when the text is taken back, and after a save made while it was being written', async () => {
    const { held, store } = record();
    const one = editor(store);
    one.type('b\n');
    await later();
    one.type('a\n');
    await later();
    expect(held.kept).toBeNull();

    let finish!: () => void;
    store.put.mockImplementationOnce((text, base) => new Promise<void>((resolve) => { finish = () => { held.kept = { text, base }; resolve(); }; }));
    one.type('c\n');
    await later();
    one.file.disk = 'c\n';
    one.draft.changed();
    void one.draft.flush();
    finish();
    await later(0);
    expect(held.kept).toBeNull();
  });

  it('is written as the page goes', async () => {
    const page = new EventTarget();
    vi.stubGlobal('addEventListener', page.addEventListener.bind(page));
    vi.stubGlobal('removeEventListener', page.removeEventListener.bind(page));
    try {
      const { held, store } = record();
      const one = editor(store);
      one.type('typed\n');
      page.dispatchEvent(new Event('pagehide'));
      await later(0);
      expect(held.kept?.text).toBe('typed\n');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('comes back with a change made to the file meanwhile beside it', async () => {
    const { store } = record({ text: 'mine\nb\nc\n', base: 'a\nb\nc\n' });
    const one = editor(store, 'a\r\nb\r\ntheirs\r\n'.replace(/\r\n/g, '\n'));
    await one.open();
    expect(one.file.text).toBe('mine\nb\ntheirs\n');
    expect(store.put).not.toHaveBeenCalled();
  });

  it('comes back as it is where its file is not known, and is not rewritten by being looked at', async () => {
    const { held, store } = record({ text: 'typed before\n', base: null });
    const one = editor(store);
    await one.open();
    expect(one.file.text).toBe('typed before\n');
    await one.draft.dispose();
    expect(held.kept).toEqual({ text: 'typed before\n', base: null });
  });

  it('of two editors on one file is what was typed last, and a save or discard drops only its own', async () => {
    const { held, store } = record();
    const files = editor(store);
    const changes = editor(store);
    files.type('from files\n');
    await later();
    // The other one opening the file sees it.
    await changes.open();
    expect(changes.file.text).toBe('from files\n');
    changes.type('from changes\n');
    await later();
    // Discarded in the first: what the second typed stays.
    files.file.text = files.file.disk;
    files.draft.changed();
    await later();
    expect(held.kept?.text).toBe('from changes\n');
    // And the first sees it in turn when it opens the file again.
    const again = editor(store);
    await again.open();
    expect(again.file.text).toBe('from changes\n');
  });

  it('says when it cannot be read or written, and opens the file all the same', async () => {
    const { store } = record();
    store.get.mockRejectedValueOnce(new Error('offline'));
    store.put.mockRejectedValueOnce(new Error('offline'));
    const one = editor(store);
    await one.open();
    expect(one.file.text).toBe('a\n');
    one.type('b\n');
    await later();
    expect(one.onError).toHaveBeenCalledTimes(2);
  });

  it('drops on discard what a write that did not come back whole may have left', async () => {
    const { held, store } = record();
    const one = editor(store);
    one.type('b\n');
    await later();
    // Nothing of the next write lands: what was there before is still its own.
    store.put.mockRejectedValueOnce(new Error('offline'));
    one.type('c\n');
    await later();
    one.type('a\n');
    await later();
    expect(held.kept).toBeNull();
    // The text lands, the rest of the write does not.
    store.put.mockImplementationOnce(async (text) => { held.kept = { text, base: null }; throw new Error('offline'); });
    one.type('d\n');
    await later();
    one.type('a\n');
    await later();
    expect(held.kept).toBeNull();
  });

  it('opens the file when reading the draft throws before it can answer', async () => {
    const { store } = record();
    store.get.mockImplementationOnce(() => { throw new TypeError('no draft call here'); });
    const one = editor(store);
    await one.open();
    expect(one.file.text).toBe('a\n');
    expect(one.onError).toHaveBeenCalledOnce();
  });
});
