import { and, eq, isNotNull } from 'drizzle-orm'
import { db } from '@main/db/client'
import { sessions } from '@main/db/schema'
import { events } from '@main/lib/events'
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents'

export async function markProviderSessionMissing(
  sessionId: string,
  expectedProviderSessionId: string
): Promise<boolean> {
  const [row] = await db
    .select({
      projectId: sessions.projectId,
      providerSessionId: sessions.providerSessionId,
      config: sessions.config
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1)
  if (!row) throw new Error(`Session not found: ${sessionId}`)
  if (!row.config) throw new Error(`Session has no config: ${sessionId}`)
  if (row.providerSessionId !== expectedProviderSessionId) return false

  const updated = await db
    .update(sessions)
    .set({
      config: { ...row.config, providerSessionState: 'missing' },
      updatedAt: new Date().toISOString()
    })
    .where(
      and(eq(sessions.id, sessionId), eq(sessions.providerSessionId, expectedProviderSessionId))
    )
    .returning({ id: sessions.id })
  if (updated.length === 0) return false

  events.emit(sessionChangedChannel, {
    sessionId,
    projectId: row.projectId,
    changes: { providerSessionState: 'missing' }
  })
  return true
}

/**
 * {@link markProviderSessionMissing} 的另一半:这条会话刚起来了(用的正是 `providerSessionId` 这一条),
 * 「引擎那边没有它」就不再成立 —— 去掉那个标记,活着的渲染端照着画,❌ 一条正在跑的会话顶着「已经没有这条会话了」。
 * 最常见的是一轮都没跑完过的会话被同一个引擎新开了(#7223)。只认刚写下的那个 id:库里已经换了就不动。
 */
export async function clearProviderSessionMissing(
  sessionId: string,
  providerSessionId: string
): Promise<boolean> {
  const [row] = await db
    .select({
      projectId: sessions.projectId,
      providerSessionId: sessions.providerSessionId,
      config: sessions.config
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1)
  if (!row?.config || row.config.providerSessionState !== 'missing') return false
  if (row.providerSessionId !== providerSessionId) return false

  // 整键去掉,与 restartSession 同一个写法。
  const { providerSessionState: _cleared, ...rest } = row.config
  const updated = await db
    .update(sessions)
    .set({ config: rest, updatedAt: new Date().toISOString() })
    .where(and(eq(sessions.id, sessionId), eq(sessions.providerSessionId, providerSessionId)))
    .returning({ id: sessions.id })
  if (updated.length === 0) return false

  events.emit(sessionChangedChannel, {
    sessionId,
    projectId: row.projectId,
    // `null` 而不是 undefined:网页宿主那条传输走 JSON,值为 undefined 的键会整个丢掉(见 sessionChangedChannel)。
    changes: { providerSessionState: null }
  })
  return true
}

/**
 * The upgrade that moves a harness into Gugu's own root, for a harness whose history it does not copy. Before it
 * publishes the new root, `providerSessionsOpenedOutside` lists the Gugu sessions of that harness that already have a
 * provider session: no session can start in Gugu's root before then (a start waits for the import), so each of them
 * was opened in the person's own installation. Once the root is published, `markProviderSessionsMoved` marks exactly
 * those, so opening one says it cannot continue and offers a new chat instead of a resume that would fail inside the
 * harness. Listing first keeps a session started right after the publish out of the list.
 */
export async function providerSessionsOpenedOutside(provider: string): Promise<string[]> {
  const rows = await db.select({ id: sessions.id }).from(sessions)
    .where(and(eq(sessions.provider, provider), isNotNull(sessions.providerSessionId)))
  return rows.map(row => row.id)
}

/** Marks the listed sessions `moved` (a session that already has a provider-session state keeps it). Returns how many. */
export async function markProviderSessionsMoved(sessionIds: readonly string[]): Promise<number> {
  let marked = 0
  for (const id of sessionIds) {
    const [row] = await db.select({ projectId: sessions.projectId, config: sessions.config }).from(sessions).where(eq(sessions.id, id))
    if (!row?.config || row.config.providerSessionState) continue
    await db.update(sessions)
      .set({ config: { ...row.config, providerSessionState: 'moved' }, updatedAt: new Date().toISOString() })
      .where(eq(sessions.id, id))
    events.emit(sessionChangedChannel, { sessionId: id, projectId: row.projectId, changes: { providerSessionState: 'moved' } })
    marked++
  }
  return marked
}
