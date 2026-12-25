import { describe, expect, it } from 'vitest';
import { spawnTreeHome } from './spawn-tree-home';

// The one placement rule every session_spawn host decides by (owner 12-11); the desktop's use of it, with the session graph
// across machines, is in session-orchestration.db.test.ts.
describe('spawnTreeHome', () => {
  it('a child under a session joins the group its tree lives in, named or not', () => {
    expect(spawnTreeHome({ parentSessionId: 'p', rootChatId: 'g', chatId: undefined })).toBe('g');
    expect(spawnTreeHome({ parentSessionId: 'p', rootChatId: 'g', chatId: 'g' })).toBe('g');
  });

  it('refuses a child under a session in no group, naming both ways out', () => {
    expect(() => spawnTreeHome({ parentSessionId: 'p', rootChatId: null, chatId: 'g' }))
      .toThrow(/^session:p is not in any group.*parent_session_id of a session that lives in a group.*parent_session_id: null with a group's chat_id/);
  });

  it('refuses another group than its tree\'s', () => {
    expect(() => spawnTreeHome({ parentSessionId: 'p', rootChatId: 'g', chatId: 'h' }))
      .toThrow('a child under session:p lives in that session\'s group (chat_id g). To keep it under session:p, omit chat_id: it starts in chat_id g. '
        + 'Only to start it in chat_id h instead, pass parent_session_id: null: it is then top-level, listed under no session (session_set_parent can reparent the listing later; its group stays).');
  });

  it('a top-level agent starts in the group it names, and needs one', () => {
    expect(spawnTreeHome({ parentSessionId: null, rootChatId: null, chatId: 'h' })).toBe('h');
    expect(() => spawnTreeHome({ parentSessionId: null, rootChatId: null, chatId: undefined })).toThrow(/^chat_id is required for a top-level agent/);
  });
});
