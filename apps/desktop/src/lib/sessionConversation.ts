import { useCallback, useSyncExternalStore } from 'react'
import { directoryDevices, directoryRows, liveDeviceSessions, subscribeDeviceSessions, type SessionDirectoryRow } from '@/session/renderer/lib/remote-sessions/session-directory'

/**
 * The conversation a session's tab is in (`AppWhere.conversation`): the person's private chat with that session's agent, as
 * the session's own row says it (`SessionpageSessionSummary.chatId`, from the roster of the machine it is on) — the chat an
 * App there is in (`getContext().chat`), on the desktop and the phone alike. Null for a session whose agent has no identity
 * yet (its private chat is made when it is provisioned).
 */
export function useSessionConversation(sessionId: string | null | undefined, deviceId?: string | null): string | null {
  // Subscribed to the one value it is (a chat id), as useAgentFolderChat below: a device heartbeat re-renders nothing here.
  const read = useCallback(() => sessionConversation(sessionId, deviceId), [sessionId, deviceId])
  return useSyncExternalStore(subscribeDeviceSessions, read)
}

/** The same row useConversationSessionSummary finds: the directory's rows, then each device's live sessions. */
function sessionRows(): SessionDirectoryRow[] {
  const live = liveDeviceSessions()
  const current = Object.entries(live).flatMap(([id, value]) => value.sessions.map((session) => ({ deviceId: id, session })))
  return [...directoryRows(directoryDevices(), live), ...current]
}

function sessionRow(rows: readonly SessionDirectoryRow[], sessionId: string, deviceId?: string | null): SessionDirectoryRow | undefined {
  return rows.find((row) => row.session.conversationId === sessionId && (!deviceId || row.deviceId === deviceId))
}

export function sessionConversation(sessionId: string | null | undefined, deviceId?: string | null): string | null {
  return sessionId ? sessionRow(sessionRows(), sessionId, deviceId)?.session.chatId ?? null : null
}

/**
 * The agent's one folder (its chat files and the computer folders mounted on it), as a chat: an agent born in a chat
 * (`bornInChatId`, a side session's taken from its parents) has that chat's folder and no other; any other agent has its
 * private chat's. Files' chat root, attachments and the agent's 「设备与文件夹」 all read it; nothing decides it again.
 * Subscribed to the one value it is (a chat id): device heartbeats and session-list changes that leave it as it was
 * re-render nothing.
 */
export function useAgentFolderChat(sessionId: string | null | undefined, deviceId?: string | null): string | null {
  const read = useCallback(() => agentFolderChat(sessionId, deviceId), [sessionId, deviceId])
  return useSyncExternalStore(subscribeDeviceSessions, read)
}

/** `privateChatFolderChat`, subscribed as useAgentFolderChat is: a chat panel's folder follows the session list. */
export function usePrivateChatFolderChat(chatId: string | null | undefined): string | null {
  const read = useCallback(() => (chatId ? privateChatFolderChat(chatId) : null), [chatId])
  return useSyncExternalStore(subscribeDeviceSessions, read)
}

/** A private chat's agent folder (`agentFolderChat` of the session that talks in it); null when no listed session does. */
export function privateChatFolderChat(chatId: string): string | null {
  const row = sessionRows().find((candidate) => candidate.session.chatId === chatId)
  return row ? agentFolderChat(row.session.conversationId, row.deviceId) : null
}

export function agentFolderChat(sessionId: string | null | undefined, deviceId?: string | null): string | null {
  if (!sessionId) return null
  const rows = sessionRows()
  const own = sessionRow(rows, sessionId, deviceId)?.session
  const seen = new Set<string>()
  for (let at = own; at && !seen.has(at.conversationId); at = at.parentConversationId ? sessionRow(rows, at.parentConversationId)?.session : undefined) {
    if (at.bornInChatId) return at.bornInChatId
    seen.add(at.conversationId)
  }
  return own?.chatId ?? null
}
