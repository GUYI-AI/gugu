// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { publishSelfIdentity } from '@/lib/selfIdentityBridge';
import { wireGroupParticipantAccount } from '@renderer/features/chats/group-participant-account';
import { groupParticipantRequests } from '@renderer/features/chats/group-participant-requests';

it('consumes late opens when the shell account changes', () => {
  const identity = (userId: string) => ({ userId, displayName: userId, guguNumber: null });
  publishSelfIdentity(identity('account-first'));
  const dispose = wireGroupParticipantAccount();
  const target = { projectId: 'p', sessionId: 's' };
  try {
    const request = groupParticipantRequests.prepare('group', target);
    publishSelfIdentity(identity('account-second'));
    expect(groupParticipantRequests.take(target, request.requestId)).toEqual({});
    expect(groupParticipantRequests.take(target)).toBeUndefined();
  } finally {
    dispose();
    publishSelfIdentity(null);
  }
});
