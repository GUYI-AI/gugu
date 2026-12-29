/**
 * A program in a sandboxed session reaches for a place on the internet: the person is asked in that session, unless it is
 * at full access (as Claude Code's bypassPermissions connects with no prompt) or they said there not to ask about this
 * host again. This computer and its network are never asked about: the box refuses them itself (`box.ts`).
 */
import { resolveSessionPermissionMode } from '@gugu/session-core/acp';
import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { ask } from '@main/core/asks';
import { SANDBOX_HOST_ALLOW, SANDBOX_HOST_ALLOW_SESSION, SANDBOX_HOST_DECLINE } from '@shared/sandbox-host-ask';

const open = new Map<string, AbortController>();

function remember(sessionId: string, host: string): void {
  db.transaction((tx) => {
    const config = tx.select({ config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId)).get()?.config;
    if (config) tx.update(sessions).set({ config: { ...config, sandboxHosts: [...new Set([...config.sandboxHosts ?? [], host])] } }).where(eq(sessions.id, sessionId)).run();
  });
}

async function allowed(sessionId: string, requestId: string, host: string): Promise<boolean> {
  const controller = new AbortController();
  open.set(requestId, controller);
  try {
    const [row] = await db.select({ config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId));
    const config = row?.config;
    if (config && (resolveSessionPermissionMode(config) === 'full-access' || config.sandboxHosts?.includes(host))) return true;
    const answer = await ask(sessionId, {
      itemId: requestId,
      kind: 'permission',
      // What a surface that does not know this source shows; those that do word it in their own language.
      title: `The isolated run wants to connect to ${host}`,
      options: [
        { optionId: SANDBOX_HOST_ALLOW, name: 'Allow', kind: 'allow_once' },
        { optionId: SANDBOX_HOST_ALLOW_SESSION, name: 'Allow and do not ask about this domain again in this session', kind: 'allow_always' },
        { optionId: SANDBOX_HOST_DECLINE, name: 'Do not allow', kind: 'reject_once' },
      ],
      origin: { source: 'sandbox-host', payload: { host } },
    }, { signal: controller.signal });
    if (typeof answer === 'string') return false;
    if (answer.optionId === SANDBOX_HOST_ALLOW_SESSION) remember(sessionId, host);
    return answer.optionId !== SANDBOX_HOST_DECLINE;
  } finally {
    open.delete(requestId);
  }
}

/** The runtime's event: a question (`host`), or that it no longer waits (`host: null`). */
export async function onSandboxHostAsked(
  { sessionId, requestId, host }: { sessionId: string; requestId: string; host: string | null },
  answer: (allow: boolean) => Promise<unknown>
): Promise<void> {
  if (host === null) {
    open.get(requestId)?.abort();
    return;
  }
  // The program inside waits for an answer: asking that fails leaves the host shut.
  let allow = false;
  try {
    allow = await allowed(sessionId, requestId, host);
  } finally {
    await answer(allow);
  }
}

/** The runtime that asked is gone: nothing waits for these answers. */
export function withdrawSandboxHostAsks(): void {
  for (const controller of open.values()) controller.abort();
}
