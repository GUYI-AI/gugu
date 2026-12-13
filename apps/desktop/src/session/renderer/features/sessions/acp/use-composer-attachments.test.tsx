import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract';
import { retainDeviceSessions, updateDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// A file put in a session page's composer goes into its agent's one folder (`agentFolderChat`): the group it was born
// in, else its private chat. Its private chat is still made (the turn's messages go there), never the files' place.
const mocks = vi.hoisted(() => ({ ensure: vi.fn(), to: null as null | (() => Promise<unknown>) }));
vi.mock('@renderer/lib/shell-port', () => ({ shellPort: () => ({ ensureAgentAddress: mocks.ensure }) }));
vi.mock('@/lib/sessionPublication', async (load) => ({ ...(await load<object>()), getRendererSession: () => ({ user: { id: 'owner' } }) }));
vi.mock('@/hooks/useAttachmentFileSelection', () => ({ useAttachmentFileSelection: () => ({}) }));
vi.mock('./use-composer-file-uploads', () => ({
  useComposerFileUploads: (args: { to: () => Promise<unknown> }) => { mocks.to = args.to; return {}; },
}));

const { useComposerAttachments } = await import('./use-composer-attachments');

const row = (conversationId: string, facts: Partial<SessionpageSessionSummary>): SessionpageSessionSummary =>
  ({ conversationId, supported: true, runtime: 'acp', ...facts }) as SessionpageSessionSummary;

function Probe({ sessionId }: { sessionId: string }) {
  useComposerAttachments({ sessionId, projectId: 'project-1', renewDraftSubmission: () => undefined } as never, (key: string) => key);
  return null;
}

// The directory lives on the window (session-directory): the page's window is up before the list is put in it.
let dom: JSDOM;
beforeEach(() => {
  dom = new JSDOM('<div id="root"></div>');
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
});

async function placedFor(sessionId: string): Promise<unknown> {
  const root = createRoot(dom.window.document.getElementById('root')!);
  act(() => root.render(<Probe sessionId={sessionId} />));
  const placed = await mocks.to!();
  act(() => root.unmount());
  return placed;
}

afterEach(() => { retainDeviceSessions([]); mocks.ensure.mockReset(); vi.unstubAllGlobals(); });

describe('session composer: where its files go', () => {
  it('an agent born in a group: the group\'s folder, ❌ its private chat', async () => {
    mocks.ensure.mockResolvedValue({ chatId: 'agent-dm' });
    updateDeviceSessions('desktop', { cached: false, loading: false, error: null, sessions: [row('born', { bornInChatId: 'group-1', chatId: 'agent-dm' })] });
    await expect(placedFor('born')).resolves.toEqual({ chatId: 'group-1', owner: 'owner' });
    expect(mocks.ensure).toHaveBeenCalledWith({ projectId: 'project-1', sessionId: 'born' });
  });

  it('a side session: its parent\'s birth group', async () => {
    mocks.ensure.mockResolvedValue({ chatId: 'child-dm' });
    updateDeviceSessions('desktop', { cached: false, loading: false, error: null, sessions: [
      row('root', { bornInChatId: 'group-1', chatId: 'root-dm' }), row('child', { parentConversationId: 'root', chatId: 'child-dm' }),
    ] });
    await expect(placedFor('child')).resolves.toEqual({ chatId: 'group-1', owner: 'owner' });
  });

  it('an agent born in no chat: its private chat, the one just made when the list does not name it yet', async () => {
    mocks.ensure.mockResolvedValue({ chatId: 'agent-dm' });
    updateDeviceSessions('desktop', { cached: false, loading: false, error: null, sessions: [row('standalone', {})] });
    await expect(placedFor('standalone')).resolves.toEqual({ chatId: 'agent-dm', owner: 'owner' });
  });
});
