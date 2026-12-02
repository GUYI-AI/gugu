import { beforeEach, expect, it, vi } from 'vitest';
import type { ComposerAttachment } from '@gugu/session-ui/react/components';
import type { TurnFileRef } from '@gugu/session-core/session-record/contract';
import { createComposerFileUploads } from '@renderer/features/sessions/acp/use-composer-file-uploads';

const placement = vi.hoisted(() => ({
  prepare: vi.fn<typeof import('@/lib/attachmentsEndpoint').prepareSessionAttachment>(),
  place: vi.fn<typeof import('@/lib/attachmentsEndpoint').placeSessionAttachment>(),
  quality: vi.fn<typeof import('@/lib/pastedScreenshot').screenshotQuality>(),
  selected: vi.fn<typeof import('@/lib/pastedScreenshot').selectedScreenshot>(),
  preview: vi.fn<typeof import('@/lib/pastedScreenshot').screenshotPreview>(),
  retry: vi.fn(),
}));
vi.mock('@/lib/attachmentsEndpoint', () => ({ prepareSessionAttachment: placement.prepare, placeSessionAttachment: placement.place }));
vi.mock('@/lib/pastedScreenshot', () => ({
  selectedScreenshot: placement.selected, screenshotQuality: placement.quality, screenshotPreview: placement.preview,
  retryScreenshot: placement.retry, toggleScreenshotQuality: vi.fn(),
}));
vi.mock('@renderer/utils/logger', () => ({ log: { warn: vi.fn() } }));

const reference = (file: File): TurnFileRef => ({ itemId: file.name, version: 1, name: file.name, mimeType: file.type, sizeBytes: file.size });

function setup(resumable = false) {
  let chips: ComposerAttachment[] = [];
  const to = vi.fn(async () => ({ chatId: 'session-chat', owner: 'owner' }));
  const uploads = createComposerFileUploads(() => ({
    to, resumable, translate: key => key,
    setAttachments: next => { chips = typeof next === 'function' ? next(chips) : next; },
  }));
  return { uploads, to, chips: () => chips };
}

beforeEach(() => {
  vi.resetAllMocks();
  placement.prepare.mockImplementation(async file => reference(file));
  placement.selected.mockImplementation(async file => file);
});

it('keeps the destination read shared and returns placed refs in the requested order', async () => {
  const first = new File(['abc'], 'first.txt', { type: 'text/plain' });
  const second = new File(['def'], 'second.txt', { type: 'text/plain' });
  const completing = Promise.withResolvers<TurnFileRef>();
  placement.place.mockImplementation((file, _prepared, _to, progress) => {
    progress?.(1, file.size);
    return file === first ? completing.promise : Promise.resolve(reference(file));
  });
  const { chips, to, uploads } = setup();
  void uploads.add({ id: 'a', name: first.name, kind: 'file' }, first);
  void uploads.add({ id: 'b', name: second.name, kind: 'file' }, second);

  await vi.waitFor(() => expect(chips()[1].state).toBe('done'));
  expect(chips()[0]).toMatchObject({ state: 'uploading', cancelable: true });
  expect(chips()[0].progress).toBeCloseTo(100 / 3);
  expect(uploads.unsettled()).toBe(true);
  expect(to).toHaveBeenCalledOnce();
  expect(uploads.files(['b', 'a'])).toEqual([reference(second)]);

  const ready = uploads.waitForUploads();
  completing.resolve(reference(first));
  await expect(ready).resolves.toBe(true);
  expect(uploads.files(['b', 'a'])).toEqual([reference(second), reference(first)]);
  expect(uploads.unsettled()).toBe(false);
});

it('retains the upload placement and confirmed bytes when a screenshot is retried', async () => {
  const screenshot = new File(['original'], 'example.png', { type: 'image/png' });
  const reduced = new File(['tiny'], 'reduced.png', { type: 'image/png' });
  placement.quality.mockReturnValue('compressed');
  placement.selected.mockResolvedValue(reduced);
  placement.preview.mockResolvedValue('data:image/png;base64,dGlueQ==');
  const retryPending = Promise.withResolvers<TurnFileRef>();
  placement.place.mockImplementationOnce(async (_file, _prepared, _to, progress, options) => {
    options!.placement!.upload = { started: true };
    progress?.(2, reduced.size);
    throw Object.assign(new Error('Upload interrupted'), { code: 'upload_lost' });
  }).mockImplementationOnce((_file, _prepared, _to, _progress, options) => {
    options?.onPhase?.('resuming');
    return retryPending.promise;
  });
  const { chips, to, uploads } = setup(true);
  await expect(uploads.add({ id: 'shot', name: screenshot.name, kind: 'image' }, screenshot)).resolves.toBe(false);
  expect(chips()[0]).toMatchObject({ state: 'error', retryable: true, meta: 'composer.attachmentUploadExpired' });

  uploads.retry('shot');
  expect(chips()[0]).toMatchObject({ state: 'uploading', progress: 50 });
  await vi.waitFor(() => expect(chips()[0].meta).toContain('composer.attachmentResuming'));
  expect(placement.place.mock.calls[1][4]?.placement).toBe(placement.place.mock.calls[0][4]?.placement);
  expect(placement.prepare).toHaveBeenCalledExactlyOnceWith(reduced);
  expect(to).toHaveBeenCalledOnce();
  expect(placement.retry).toHaveBeenCalledWith(screenshot);
  retryPending.resolve(reference(reduced));
  await expect(uploads.waitForUploads()).resolves.toBe(true);
  expect(chips()[0]).toMatchObject({ state: 'done', name: reduced.name, imageQuality: 'compressed' });
});

it('ignores a transfer that settles after its chip is removed', async () => {
  const file = new File(['abc'], 'removed.txt', { type: 'text/plain' });
  const completing = Promise.withResolvers<TurnFileRef>();
  placement.place.mockReturnValue(completing.promise);
  const { uploads } = setup();
  const result = uploads.add({ id: 'removed', kind: 'file', name: file.name }, file);
  await vi.waitFor(() => expect(placement.place).toHaveBeenCalledOnce());

  uploads.keepOnly(new Set());
  expect(placement.place.mock.calls[0][4]?.signal?.aborted).toBe(true);
  completing.resolve(reference(file));
  await expect(result).resolves.toBe(false);
  expect(uploads.has('removed')).toBe(false);
  expect(uploads.files(['removed'])).toEqual([]);
});
