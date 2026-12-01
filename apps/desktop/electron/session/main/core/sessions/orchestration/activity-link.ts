import { parseConversationLink } from '@gugu/core/shared/ui/guguLink';
import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';

export function withActivitySource(text: string, sourceLink?: string): string {
  if (!sourceLink) return text;
  if (!parseConversationLink(sourceLink)?.messageId) throw new Error('source_link requires a message reference');
  return `Source: [original request](${sourceLink})\n\n${text}`;
}

export async function rememberActivitySource(sessionId: string, link: string): Promise<void> {
  db.transaction((tx) => {
    const row = tx.select({ config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!row?.config) throw new Error('Activity session is unavailable');
    const links = row.config.activitySourceLinks ?? [];
    if (!links.includes(link)) tx.update(sessions).set({ config: { ...row.config, activitySourceLinks: [...links, link] } }).where(eq(sessions.id, sessionId)).run();
  });
}
