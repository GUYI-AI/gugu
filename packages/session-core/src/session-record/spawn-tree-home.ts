/**
 * Where a session_spawn child lives (owner 12-11): the group its tree's root was created in. A child is listed under its
 * root's group, so it is born there too — never in no group, never in another group than the one it is listed in.
 * Every host that runs session_spawn decides by this one function (the desktop for itself and for other machines; the
 * phone host is meant to call it too). App spawns are not session_spawn and keep NOT_IN_ANY_CHAT.
 *
 * - `parentSessionId`: the child's parent (by default its caller); null = a top-level agent.
 * - `rootChatId`: the chat the root of the parent's tree was created in (sessionBornInChatId); null = none. Unused
 *   when there is no parent.
 * - `chatId`: the chat_id the caller named, if any.
 *
 * Returns the chat the child is born in; throws, saying what to pass instead, when the child would live in no group.
 */
export function spawnTreeHome(input: { parentSessionId: string | null; rootChatId: string | null; chatId: string | undefined }): string {
  const { parentSessionId, rootChatId, chatId } = input;
  if (parentSessionId === null) {
    if (chatId) return chatId;
    throw new Error('chat_id is required for a top-level agent (parent_session_id: null, listed under no session): pass the group it starts in, from group_list. To list it under you instead, leave parent_session_id out; that works only when your session tree lives in a group.');
  }
  if (!rootChatId) {
    throw new Error(
      `session:${parentSessionId} is not in any group, so a child cannot be placed under it. Pass parent_session_id of a session that lives in a group `
      + '(session_peers) to place it under that session, or parent_session_id: null with a group\'s chat_id to start it top-level in that group, listed under no session.',
    );
  }
  if (chatId && chatId !== rootChatId) {
    throw new Error(
      `a child under session:${parentSessionId} lives in that session's group (chat_id ${rootChatId}). To keep it under session:${parentSessionId}, `
      + `omit chat_id: it starts in chat_id ${rootChatId}. Only to start it in chat_id ${chatId} instead, pass parent_session_id: null: `
      + 'it is then top-level, listed under no session (session_set_parent can reparent the listing later; its group stays).',
    );
  }
  return rootChatId;
}
