// @vitest-environment jsdom
import '../../../../../../tests/support/setup';
import { AssistantRuntimeProvider, useExternalStoreRuntime, type AttachmentAdapter, type ThreadMessageLike } from '@assistant-ui/react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThreadComposer } from '@/components/assistant-ui/thread.aui';
import { ThemeProvider } from '@/store/theme';
import { createReactHarness } from '../../../../../../tests/support/testHarness';

const notifications = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('@/lib/notices', async (original) => ({
  ...await original<typeof import('@/lib/notices')>(), notify: notifications.notify,
}));

const messages: ThreadMessageLike[] = [];
const onNew = async () => {};

function ComposerFixture({ attachments }: { attachments: AttachmentAdapter }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({ messages, convertMessage: (message) => message, onNew, adapters: { attachments } });
  return <ThemeProvider>
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadComposer autoFocus={false} submitOnEnter={false} sendDisabled={false} />
    </AssistantRuntimeProvider>
  </ThemeProvider>;
}

describe('thread composer attachments', () => {
  let harness: ReturnType<typeof createReactHarness>;

  beforeEach(() => {
    notifications.notify.mockClear();
    harness = createReactHarness();
  });

  afterEach(() => { harness.cleanup(); });

  it('releases a failed selection so the same file can be picked again', async () => {
    const add = vi.fn<AttachmentAdapter['add']>()
      .mockRejectedValueOnce(new Error('cannot stage the file'))
      .mockImplementation(async ({ file }) => ({
        id: 'selected-file', type: 'document', name: file.name, contentType: file.type, file,
        status: { type: 'requires-action', reason: 'composer-send' },
      }));
    const attachments: AttachmentAdapter = {
      accept: '*', add,
      remove: async () => {},
      send: async (attachment) => ({ ...attachment, status: { type: 'complete' }, content: [] }),
    };
    await harness.render(<ComposerFixture attachments={attachments} />);
    const input = harness.container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    const file = new File(['memo'], 'memo.txt', { type: 'text/plain' });
    const choose = async () => {
      await act(async () => {
        Object.defineProperty(input, 'files', { value: [file], configurable: true });
        input!.dispatchEvent(new Event('change', { bubbles: true }));
      });
    };

    await choose();
    expect(add).toHaveBeenCalledExactlyOnceWith({ file });
    expect(notifications.notify).toHaveBeenCalledOnce();
    expect(harness.container.querySelector('[data-slot="composer-attachment"]')).toBeNull();

    await choose();
    expect(add).toHaveBeenCalledTimes(2);
    expect(add).toHaveBeenLastCalledWith({ file });
    expect(notifications.notify).toHaveBeenCalledOnce();
    expect(harness.container.querySelector('[data-slot="composer-attachment"]')?.textContent).toContain('memo.txt');
  });
});
