// @vitest-environment jsdom
import { observable } from 'mobx';
import { beforeEach, expect, it, vi } from 'vitest';
import { readNativeOfflineDraft } from '@/lib/nativeOfflineDraft';
import { viewStateCache } from '@renderer/lib/stores/view-state-cache';
import type { AcpChatStore } from './acp-chat-store';
import { draftReturn, keepComposerDraft } from './keep-composer-draft';

vi.mock('@/lib/outbox/kinds/sessionInput', () => ({ state: () => ({ accountId: 'owner', valid: () => true }) }));

const composer = () => observable({ runtimeSessionId: 's', isTransient: false, draftText: '', draftAwaitingSlot: false,
  setDraftText(text: string) { this.draftText = text; } }) as unknown as AcpChatStore;
beforeEach(() => { localStorage.clear(); viewStateCache.forget('view:'); });

it('gives a cancelled message back to the open composer, before what was typed since', () => {
  const store = composer();
  const close = keepComposerDraft(store, 'host', 'owner')!;
  const giveBack = draftReturn(store);
  store.setDraftText('typed since');
  giveBack('cancelled');
  expect(store.draftText).toBe('cancelled\ntyped since');
  close();
});

it('gives it back to the conversation whose composer closed before the answer came', () => {
  const store = composer();
  const close = keepComposerDraft(store, 'host', 'owner')!;
  const giveBack = draftReturn(store);
  close();
  giveBack('cancelled');
  expect(readNativeOfflineDraft('host', 's')).toBe('cancelled');
  const reopened = composer();
  keepComposerDraft(reopened, 'host', 'owner')!();
  expect(reopened.draftText).toBe('cancelled');
});
