import { and, isNull } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { mapSessionRowToSession } from './utils';
import { visibleToCurrentAccount } from './session-owner';

/**
 * spec session-graph:这台机器上的会话(未归档的)。宿主内部按 id 找行的读者不分账号;
 * `signedIn`:只列此刻账号的(人看得见的那张面,session-owner.ts)。
 *
 * 唤醒入口也只找未归档会话。身份名录可显式包含归档行,不能借可见列表判死亡或丢失其标题。
 */
export async function getSessions({ includeArchived = false, signedIn = false }: { includeArchived?: boolean; signedIn?: boolean } = {}) {
  const rows = await db
    .select({ session: sessions })
    .from(sessions)
    .where(and(includeArchived ? undefined : isNull(sessions.archivedAt), signedIn ? visibleToCurrentAccount() : undefined));
  return rows.map(({ session }) => mapSessionRowToSession(session, false));
}

