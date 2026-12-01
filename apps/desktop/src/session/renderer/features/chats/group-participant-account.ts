import { readSelfIdentityBridge } from '@/lib/selfIdentityBridge';
import { groupParticipantRequests } from './group-participant-requests';

/** Pending opens belong to the signed-in person. */
export function wireGroupParticipantAccount(): () => void {
  const identity = readSelfIdentityBridge();
  let current: string | null | undefined;
  const sync = () => {
    const accountId = identity?.getSnapshot()?.userId ?? null;
    if (accountId === current) return;
    current = accountId;
    groupParticipantRequests.cancelAll();
  };
  sync();
  return identity?.subscribe(sync) ?? (() => {});
}
