// @vitest-environment node
import * as encoding from 'lib0/encoding';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FRAME_TYPE, readFrameHead } from './app-runtime-protocol';
import { FileSyncRelay, type SocketEvents } from './file-sync-core';

function frame(key: string, type: number, write: (e: encoding.Encoder) => void = () => {}): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarString(e, key);
  encoding.writeVarUint(e, type);
  write(e);
  return encoding.toUint8Array(e);
}

/** A page that wrote to a working-copy file while its service was out of reach, then closed: the relay holds its will. */
function closedPageWithWill() {
  let service: SocketEvents | null = null;
  const sent: Uint8Array[] = [];
  const editLost = vi.fn();
  const relay = new FileSyncRelay({
    serviceUrl: () => '',
    connect: vi.fn(),
    connectLocal: (events) => {
      service = events;
      return { send: (f) => sent.push(f), close: vi.fn(), ping: () => false, terminate: vi.fn() };
    },
    token: async () => null,
    hasCapability: () => true,
    warn: vi.fn(),
    editLost,
  });
  const docName = 'wc:task/notes.md';
  const page = relay.attachPage(1, 'app', { post: vi.fn(), close: vi.fn() });
  relay.grant(page, { docName, itemId: 'item', access: 'rw', needs: null });
  relay.fromPage(page, { t: 'will', docName, update: Uint8Array.of(1, 2, 3).buffer });
  relay.pageGone(1);
  // The service comes back: the will is handed to it.
  service!.open();
  const key = sent.map((f) => readFrameHead(f)).find((head) => head?.type === FRAME_TYPE.Auth)!.key;
  return { service: service!, key, editLost, docName };
}

describe('an edit a closed page left to be saved', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('refused by the service: the person is told', () => {
    const { service, key, editLost, docName } = closedPageWithWill();
    service.message(frame(key, FRAME_TYPE.Auth, (e) => {
      encoding.writeVarUint(e, 1);
      encoding.writeVarString(e, 'stale-epoch:4');
    }));
    expect(editLost).toHaveBeenCalledExactlyOnceWith(docName);
  });

  it('not confirmed in time: the person is told', () => {
    const { editLost, docName } = closedPageWithWill();
    vi.advanceTimersByTime(29_999);
    expect(editLost).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(editLost).toHaveBeenCalledExactlyOnceWith(docName);
  });

  it('saved: nobody is told, then or later', () => {
    const { service, key, editLost } = closedPageWithWill();
    service.message(frame(key, FRAME_TYPE.SyncStatus, (e) => encoding.writeVarUint(e, 1)));
    vi.advanceTimersByTime(60_000);
    expect(editLost).not.toHaveBeenCalled();
  });
});
