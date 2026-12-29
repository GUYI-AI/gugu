import { expect, it, vi } from 'vitest';
import { APP_CHOOSE_CREDENTIAL_METHOD, APP_HOST_ACTION_METHOD, APP_PICK_DISPATCH_TARGET_METHOD } from '@shared/extensions/host-actions';
import { answerWith } from '../../../../foundation/server/window-calls';
import { rendererAnswers, setAppHostWindowChannel, type AppHostWindowChannel } from './app-bridge-relay';

it('an account process reaches three commands of the page, and no other', async () => {
  const page = vi.fn(async () => 'answered'), answerWindowCall = async (method: string, ask: unknown) => answerWith(rendererAnswers, method, ask, 'A');
  const heard = () => () => undefined;
  setAppHostWindowChannel({
    invokeRendererExtensions: page, onHostWindowFullScreenChange: heard, onHostWindowFocusChange: heard, onHostPresentationChange: heard,
  } as unknown as AppHostWindowChannel, { pushAppState: vi.fn(), pushContext: vi.fn() });
  for (const method of [APP_PICK_DISPATCH_TARGET_METHOD, APP_CHOOSE_CREDENTIAL_METHOD, APP_HOST_ACTION_METHOD]) {
    await expect(answerWindowCall('appRenderer', { method, params: { a: 1 }, embedderId: 7 })).resolves.toBe('answered');
    expect(page).toHaveBeenLastCalledWith(method, { a: 1 }, 7);
  }
  page.mockClear();
  await expect(answerWindowCall('appRenderer', { method: 'extensions.other', params: {}, embedderId: 7 })).rejects.toThrow('Unknown App renderer command');
  await expect(answerWindowCall('other', {})).rejects.toMatchObject({ code: 'unknown_method' });
  expect(page).not.toHaveBeenCalled();
});
