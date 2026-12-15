// An old owner can have either a current or parked session. Mixed caches must prefer the newer keys.
export const rosterCases = [
  { spelling: 'current', cache: { sessionpage_owner_user_id: 'A', emdash_session_id: 'a' } },
  { spelling: 'previous', cache: { taskpage_owner_user_id: 'A', emdash_conversation_id: 'a' } },
  { spelling: 'previous parked', cache: { taskpage_owner_user_id: 'A', taskpage_parked_conversation_id: 'a' } },
  { spelling: 'mixed', cache: {
    sessionpage_owner_user_id: 'A', emdash_session_id: 'a', sessionpage_parked_session_id: 'b',
    taskpage_owner_user_id: 'B', emdash_conversation_id: 'unassigned', taskpage_parked_conversation_id: 'unassigned',
  } },
];
