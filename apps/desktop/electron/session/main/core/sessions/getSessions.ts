import { isNull } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { mapSessionRowToSession } from './utils';
import { accountSessions, type Viewer } from './account-sessions';

/**
 * spec session-graph:这台机器上的会话(未归档的),**不分账号** —— 宿主内部按 id 找行的读者用它。
 * 人看得见的那张面(侧栏、手机、网页、搜索)只列此刻账号的会话:`getAccountSessions`(account-sessions.ts)。
 *
 * 唤醒入口也只找未归档会话。身份名录可显式包含归档行,不能借可见列表判死亡或丢失其标题。
 */
export async function getSessions({ includeArchived = false }: { includeArchived?: boolean } = {}) {
  const rows = await db
    .select({ session: sessions })
    .from(sessions)
    .where(includeArchived ? undefined : isNull(sessions.archivedAt));
  return rows.map(({ session }) => mapSessionRowToSession(session, false));
}

/** What the person's surfaces list: the same rows, only those `viewer` is shown (account-sessions.ts). */
export async function getAccountSessions(viewer: Viewer, { includeArchived = false }: { includeArchived?: boolean } = {}) {
  const s = accountSessions(viewer);
  const rows = await db.with(s).select().from(s).where(includeArchived ? undefined : isNull(s.archivedAt));
  return rows.map((session) => mapSessionRowToSession(session, false));
}
