import { describe, expect, it, vi } from 'vitest';
import { filesApi } from './create-gugu-files';
import { cloudPart } from './create-gugu-parts';
import type { GuguHost } from './host';

const file = { chat: '0c4a7e10-0000-4000-8000-000000000001', id: 'file-1' };
const place = { chat: file.chat };
type FilesHost = GuguHost['appFiles'];

function fileFixture(appFiles: Partial<FilesHost>, raw: Record<string, unknown> = {}) {
  const reportError = vi.fn<GuguHost['reportError']>().mockResolvedValue(undefined);
  const onFilesChanged = vi.fn<GuguHost['onFilesChanged']>().mockReturnValue(() => undefined);
  const host = { appFiles, reportError, onFilesChanged, ...raw } as unknown as GuguHost & Record<string, unknown>;
  const loadFiles = vi.fn<Parameters<typeof filesApi>[2]>();
  const selection = { keydown: vi.fn(), hold: () => () => undefined, remember: vi.fn(), show: vi.fn(), showBar: vi.fn() };
  return { api: filesApi(host, host, loadFiles, selection), host, reportError, onFilesChanged, loadFiles };
}

describe('App runtime file capabilities', () => {
  it('validates an absent watch place before registering for file events', () => {
    const watch = vi.fn<FilesHost['watch']>();
    const { api, onFilesChanged } = fileFixture({ watch });

    expect(() => api.onChanged(null, vi.fn())).toThrow(
      expect.objectContaining({ code: 'invalid', message: expect.stringContaining('Say where') }),
    );
    expect(watch).not.toHaveBeenCalled();
    expect(onFilesChanged).not.toHaveBeenCalled();
  });

  it('reports a primitive registration rejection but keeps unregister rejection quiet', async () => {
    const stopping = Promise.withResolvers<void>();
    const watch = vi.fn<FilesHost['watch']>().mockImplementation(async ({ on }) => {
      if (on) throw 'registration refused';
      stopping.resolve();
      throw new Error('already stopped');
    });
    const { api, reportError } = fileFixture({ watch });
    reportError.mockRejectedValueOnce(new Error('reporting unavailable'));

    const onReady = vi.fn();
    const off = api.onChanged(place, vi.fn(), { onReady });
    off();
    await stopping.promise;
    expect(onReady).not.toHaveBeenCalled();
    expect(watch.mock.calls.map(([request]) => request)).toEqual([
      { watchId: '1', place, on: true },
      { watchId: '1', place, on: false },
    ]);
    expect(reportError).toHaveBeenCalledExactlyOnceWith(
      `gugu.files.onChanged(chat:${file.chat}): registration refused`,
    );
  });

  it('does not tell a listener it is ready if it stopped before the host acknowledgement', async () => {
    const registration = Promise.withResolvers<void>();
    const stopped = Promise.withResolvers<void>();
    const watch = vi.fn<FilesHost['watch']>().mockImplementation(({ on }) => {
      if (on) return registration.promise;
      stopped.resolve();
      return Promise.resolve();
    });
    const { api } = fileFixture({ watch });
    const onReady = vi.fn(), onChange = vi.fn();
    const off = api.onChanged(place, onChange, { onReady });
    off();
    registration.resolve();
    await stopped.promise;
    expect(watch).toHaveBeenCalledTimes(2);
    expect(onReady).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('converts a primitive folder failure to an invalid upload without contacting the host', async () => {
    const upload = vi.fn<FilesHost['upload']>();
    const { api, loadFiles } = fileFixture({ upload });
    const target = { ...place, get folder() { throw 'folder unavailable'; } };

    await expect(api.upload(target)).rejects.toMatchObject({ code: 'invalid', message: 'folder unavailable' });
    expect(upload).not.toHaveBeenCalled();
    expect(loadFiles).not.toHaveBeenCalled();
  });

  it('omits the file name when the opening entry supplies an empty string', async () => {
    const openWith = vi.fn<NonNullable<FilesHost['openWith']>>().mockResolvedValue(undefined);
    const download = vi.fn<NonNullable<FilesHost['download']>>();
    const { api } = fileFixture({ openWith, download });
    if (!api.openWith) throw new Error('fixture is missing openWith');

    await api.openWith({ ...file, name: '' }, { tab: undefined });
    expect(openWith).toHaveBeenCalledExactlyOnceWith({ ref: file, tab: undefined });
  });

  it('ignores unrelated progress for a download and forward and detaches both listeners', async () => {
    type Progress = (id: string, done: number, total: number) => void;
    const receivers = new Set<Progress>();
    const onDownloadProgress = (receive: Progress) => {
      receivers.add(receive);
      return () => receivers.delete(receive);
    };
    const saving = Promise.withResolvers<boolean>();
    const forwarding = Promise.withResolvers<void>();
    const download = vi.fn<NonNullable<FilesHost['download']>>().mockReturnValue(saving.promise);
    const openWith = vi.fn<NonNullable<FilesHost['openWith']>>();
    const forward = vi.fn(async (_request: { refs: unknown[]; transferId?: string }) => forwarding.promise);
    const { api } = fileFixture({ download, forward, openWith }, { onDownloadProgress });
    if (!api.download || !api.forward) throw new Error('fixture is missing transfer verbs');
    const savedProgress = vi.fn();
    const forwardedProgress = vi.fn();

    const downloadResult = api.download(file, { onProgress: savedProgress });
    const forwardResult = api.forward(file, { onProgress: forwardedProgress });
    for (const receive of receivers) receive('unrelated', 1, 2);
    expect(savedProgress).not.toHaveBeenCalled();
    expect(forwardedProgress).not.toHaveBeenCalled();

    const downloadRequest = download.mock.calls[0]?.[0];
    const downloadId = downloadRequest && 'ref' in downloadRequest ? downloadRequest.transferId : undefined;
    const forwardId = forward.mock.calls[0]?.[0].transferId;
    if (!downloadId || !forwardId) throw new Error('fixture did not receive transfer ids');
    for (const receive of receivers) receive(downloadId, 3, 5);
    expect(savedProgress).toHaveBeenCalledExactlyOnceWith(3, 5);
    expect(forwardedProgress).not.toHaveBeenCalled();

    saving.resolve(true);
    forwarding.resolve();
    await expect(downloadResult).resolves.toBe(true);
    await expect(forwardResult).resolves.toBeUndefined();
    expect(receivers.size).toBe(0);
  });
});

describe('App runtime cloud capabilities', () => {
  it('reports a primitive subscription rejection and releases the handler once', async () => {
    const reported = Promise.withResolvers<void>();
    const subscribe = vi.fn(async () => { throw 'subscription refused'; });
    const unsubscribe = vi.fn().mockResolvedValue(undefined);
    const reportError = vi.fn(async (_message: string) => {
      reported.resolve();
      throw new Error('reporting unavailable');
    });
    const raw = {
      cloud: { read: vi.fn(), subscribe, unsubscribe },
      onCloudHeard: vi.fn(() => () => undefined),
      reportError,
    } as unknown as GuguHost & Record<string, unknown>;
    const { cloud } = cloudPart(raw, raw) as { cloud: { on(topic: string, event: string, handler: () => void): () => void } };

    const off = cloud.on('docs', 'changed', vi.fn());
    await reported.promise;
    expect(reportError).toHaveBeenCalledExactlyOnceWith('gugu.cloud.on(docs): subscription refused');
    off();
    off();
    expect(unsubscribe).toHaveBeenCalledExactlyOnceWith('docs', 'changed');
  });
});
