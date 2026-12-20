import { isNull } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { mapSessionRowToLifecycle, type LifecycleSession } from './utils';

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
