import { expect, it } from 'vitest';
import { chatView } from './view';

// An owned agent's DM is judged where a chat becomes a block (OwnedAgentChatBoundary), not by the view's guard.
it.each(['owned-dm', 'dm', 'group', 'topic'])('admits the chat view for %s', chatId => {
  expect(chatView.canActivate({ chatId })).toEqual({ ok: true });
});
it('sends a chat view without a chat home', () => {
  expect(chatView.canActivate({})).toEqual({ ok: false, redirect: 'home' });
});
