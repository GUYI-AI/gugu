// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { publishSelfIdentity } from '@/lib/selfIdentityBridge';
import { publishRendererSession } from '@/lib/sessionPublication';
import { wireGroupParticipantAccount } from '@renderer/features/chats/group-participant-account';
import { groupParticipantPanes } from '@renderer/features/chats/group-participant-panes';
import { groupParticipantRequests } from '@renderer/features/chats/group-participant-requests';

it('switches preference scopes and consumes late opens when the shell account changes', () => {
  // The shell signs in as `userId`: its session, then who that is.
  const signIn = (userId: string | null) => {
    publishRendererSession(userId ? 'SIGNED_IN' : 'SIGNED_OUT', (userId && { user: { id: userId } }) as never);
    publishSelfIdentity(userId ? { userId, displayName: userId, guguNumber: null } : null);
  };
  signIn('account-first');
  const dispose = wireGroupParticipantAccount();
  const target = { projectId: 'p', sessionId: 's' };
  try {
    groupParticipantPanes.rememberWidth(610);
    const request = groupParticipantRequests.prepare('group', target);
    signIn('account-second');
    expect(groupParticipantPanes.rightWidth).toBe(480);
    expect(groupParticipantRequests.take(target, request.requestId)).toEqual({});
    expect(groupParticipantRequests.take(target)).toBeUndefined();
    groupParticipantPanes.rememberWidth(420);
    signIn('account-first');
    expect(groupParticipantPanes.rightWidth).toBe(610);
    signIn(null);
    expect(groupParticipantPanes.placements.size).toBe(0);
  } finally {
    dispose();
    signIn(null);
  }
});
