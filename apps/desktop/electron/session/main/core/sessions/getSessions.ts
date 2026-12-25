import { isNull } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import type { Session } from '@shared/core/sessions/sessions';
import { listedSessionRows } from './session-row-readers';
import { mapSessionRowToLifecycle, mapSessionRowToSession, type LifecycleSession } from './utils';

/**
 * spec session-graph:**会话的可见性只有一个过滤器** —— `sessions.archived_at`。这是生命周期的读法(启动、停、重载、按 id 投递):
 * 每一行都在,不带名字;这个 GUGU_HOME 叫不出名字的行也照样找得到(@@@session-outside-home)。列表走 `listedSessionRows`。
 *
 * 唤醒入口也只找未归档会话。身份名录可显式包含归档行,不能借可见列表判死亡或丢失其标题。
 */
export async function getSessions({ includeArchived = false }: { includeArchived?: boolean } = {}): Promise<LifecycleSession[]> {
  const rows = await db
    .select({ session: sessions })
    .from(sessions)
    .where(includeArchived ? undefined : isNull(sessions.archivedAt));
  return rows.map(({ session }) => mapSessionRowToLifecycle(session, false));
}

/** The sessions a list shows (the sidebar's facts), with their names, through the one listing source (@@@session-outside-home). */
export async function getListedSessions({ includeArchived = false }: { includeArchived?: boolean } = {}): Promise<Session[]> {
  const rows = await db
    .select({ session: sessions })
    .from(sessions)
    .where(includeArchived ? undefined : isNull(sessions.archivedAt));
  return listedSessionRows(rows.map(({ session }) => session)).map(({ row, name }) => mapSessionRowToSession(row, false, name));
}
