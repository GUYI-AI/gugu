import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ emit: vi.fn(), session: undefined as unknown }));
vi.mock('electron', () => ({ app: { getName: () => 'gugu' }, session: { fromPartition: () => mocks.session } }));
vi.mock('@main/lib/events', () => ({ events: { emit: mocks.emit } }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), debug: vi.fn() } }));
vi.mock('@main/core/files/preview-protocol', () => ({ setupBrowserPreviewProtocol: vi.fn() }));
vi.mock('@main/core/shared/embedded-page-permissions', () => ({ applyEmbeddedPagePermissions: vi.fn() }));
vi.mock('./browser-webcontents-registry', () => ({ browserWebContentsRegistry: {} }));
vi.mock('./remote-loopback-requests', () => ({ installRemoteLoopbackRequests: vi.fn() }));

import { browserDownloadFailedChannel } from '@shared/events/browserEvents';
import { configureBrowserProfileSession } from './browser-profile-session';

it('says once that a download stopped short, and nothing about one that finished', () => {
  const ses = Object.assign(new EventEmitter(), {
    getUserAgent: () => 'Mozilla/5.0', setUserAgent: vi.fn(),
    webRequest: { onBeforeSendHeaders: vi.fn(), onHeadersReceived: vi.fn(), onCompleted: vi.fn(), onErrorOccurred: vi.fn() },
  });
  mocks.session = ses;
  configureBrowserProfileSession('persist:download-notice');
  const item = (filename: string) => Object.assign(new EventEmitter(), { getFilename: () => filename });
  const failed = item('report.bin'), finished = item('done.bin');
  ses.emit('will-download', {}, failed);
  ses.emit('will-download', {}, finished);
  failed.emit('updated', {}, 'interrupted');
  failed.emit('done', {}, 'interrupted');
  finished.emit('updated', {}, 'progressing');
  finished.emit('done', {}, 'completed');
  expect(mocks.emit.mock.calls).toEqual([[browserDownloadFailedChannel, { filename: 'report.bin' }]]);
});
