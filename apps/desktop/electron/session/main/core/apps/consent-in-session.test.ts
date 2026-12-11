// D-31 (owner 10-06「怎么符合用户思维和操作路径怎么来」; L11 复核 67): an agent's App install is asked as an approval on its
// session's timeline — wherever the person follows it, a chat-UI session or a terminal one — and in this window too, raised in
// front of them only when they are at this computer (125 10-06: the in-use branch is checked here and with the main-process
// hook, never by raising a window on mac1). Only an install answered on a sheet that showed it is taken.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ powerMonitor: { getSystemIdleTime: () => 999 } }));
vi.mock('./app-bridge-relay', () => ({ requestAppInstallConsent: vi.fn(), closeAppInstallConsent: vi.fn() }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const { askInstallInSession, IN_USE_IDLE_SECONDS } = await import('./consent-in-session');
const { log } = await import('@main/lib/logger');

const request = {
  sourceDir: '/tmp/reader',
  manifest: { id: 'reader', name: 'Reader' },
  manifestDigest: 'digest-r',
  revokedPermissions: [],
  given: { first: true },
} as never;
const requester = { name: 'Claude 1', agentUserId: 'agent-1' };

type Asked = {
  sessionId: string;
  request: { itemId: string; title: string; options: { optionId: string }[]; origin: { source: string; payload: { request: Record<string, unknown> } } };
  options: { signal?: AbortSignal; refuse?: (answer: { optionId: string; digest?: string }) => string | null };
};
type Answer = { optionId: string; by: string; digest?: string } | 'withdrawn' | 'timeout' | 'unavailable';

/** The session timeline as ask / respond see it: `answer` settles the ask as a surface's respond would. */
function world(options: { idle?: number; window?: (request: unknown) => Promise<{ outcome: string }> } = {}) {
  const asked: Asked[] = [];
  let answer: (result: Answer) => void = () => undefined;
  const responses: Record<string, unknown>[] = [];
  const timeline = {
    ask: (sessionId: string, ask: Asked['request'], opts: Asked['options']) => {
      asked.push({ sessionId, request: ask, options: opts });
      return new Promise<Answer>((resolve) => {
        answer = resolve;
        opts.signal?.addEventListener('abort', () => resolve('withdrawn'));
      });
    },
    respond: async (input: Record<string, unknown>) => {
      responses.push(input);
      const refusal = asked[0]?.options.refuse?.(input as never);
      if (refusal) return { ok: false, error: { code: 'host_ask_refused', message: refusal } };
      answer({ optionId: input.optionId as string, by: input.by as string, ...(input.digest ? { digest: input.digest as string } : {}) });
      return { ok: true, value: { accepted: true } };
    },
  };
  const windows: { request: Record<string, unknown>; raise: boolean }[] = [];
  const closed: string[] = [];
  const dependencies = {
    timeline: async () => timeline as never,
    idleSeconds: () => options.idle ?? 999,
    window: (sheet: unknown, { raise }: { raise: boolean }) => {
      windows.push({ request: sheet as Record<string, unknown>, raise });
      return options.window ? options.window(sheet) : new Promise<never>(() => undefined);
    },
    closeWindow: async (requestId: string) => void closed.push(requestId),
  };
  return { asked, windows, closed, responses, dependencies, answer: (result: Answer) => answer(result) };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => vi.useRealTimers());

describe('an agent’s App install, asked as an approval in its session (D-31)', () => {
  it("asks on the agent's session: who asks, for what, the two answers — the window draws the same ask", async () => {
    const w = world();
    const result = askInstallInSession('conv-1', request, requester, w.dependencies as never);
    await flush();
    expect(w.asked).toHaveLength(1);
    const { request: ask, sessionId } = w.asked[0]!;
    expect(sessionId).toBe('conv-1');
    expect(ask.options.map((option) => option.optionId)).toEqual(['install', 'decline']);
    expect(ask.origin.source).toBe('app-install');
    expect(ask.origin.payload.request).toMatchObject({ manifestDigest: 'digest-r', requestId: ask.itemId, requester });
    expect(w.windows[0]?.request).toMatchObject({ requestId: ask.itemId, requester });
    // Answered on another surface, with what it showed and where the person ticked: the sheet here goes.
    w.answer({ optionId: 'install', by: 'phone', digest: 'digest-r' });
    await expect(result).resolves.toEqual({ outcome: 'confirmed' });
    expect(w.closed).toEqual([ask.itemId]);
  });

  it('an install answered without the fingerprint of what it may do is refused — the ask stays (an older screen)', async () => {
    const w = world();
    void askInstallInSession('conv-1', request, requester, w.dependencies as never);
    await flush();
    const refuse = w.asked[0]!.options.refuse!;
    expect(refuse({ optionId: 'install' })).toMatch(/shows what it may do/);
    expect(refuse({ optionId: 'install', digest: 'digest-other' })).toMatch(/shows what it may do/);
    expect(refuse({ optionId: 'install', digest: 'digest-r' })).toBeNull();
    // No is no, from any screen.
    expect(refuse({ optionId: 'decline' })).toBeNull();
  });

  it('comes in front of the person only when they are at this computer', async () => {
    const away = world({ idle: IN_USE_IDLE_SECONDS });
    void askInstallInSession('conv-1', request, requester, away.dependencies as never);
    const here = world({ idle: IN_USE_IDLE_SECONDS - 1 });
    void askInstallInSession('conv-1', request, requester, here.dependencies as never);
    await flush();
    expect(away.windows.map((window) => window.raise)).toEqual([false]);
    expect(here.windows.map((window) => window.raise)).toEqual([true]);
  });

  it("this window's answer goes through the session's respond, with the fingerprint of the sheet it showed", async () => {
    const w = world({ window: async () => ({ outcome: 'confirmed' }) });
    const result = askInstallInSession('conv-1', request, requester, w.dependencies as never);
    await expect(result).resolves.toEqual({ outcome: 'confirmed' });
    expect(w.responses).toEqual([
      { conversationId: 'conv-1', itemId: w.asked[0]!.request.itemId, kind: 'permission', optionId: 'install', digest: 'digest-r', by: 'desktop' },
    ]);
  });

  it('a no here is a no in the session', async () => {
    const w = world({ window: async () => ({ outcome: 'declined' }) });
    await expect(askInstallInSession('conv-1', request, requester, w.dependencies as never)).resolves.toEqual({ outcome: 'declined' });
    expect(w.responses[0]).toMatchObject({ optionId: 'decline' });
    expect(w.responses[0]).not.toHaveProperty('digest');
  });

  it('I8 the sheet here closed (Esc, the scrim) is no answer: the ask stays in the session for another screen', async () => {
    const w = world({ window: async () => ({ outcome: 'dismissed' }) });
    const result = askInstallInSession('conv-1', request, requester, w.dependencies as never);
    let settled = false;
    void result.then(() => (settled = true));
    await flush();
    expect(w.responses).toEqual([]);
    expect(settled).toBe(false);
    w.answer({ optionId: 'install', by: 'phone', digest: 'digest-r' });
    await expect(result).resolves.toEqual({ outcome: 'confirmed' });
  });

  it('the shared Ask timeout closes this window without a second clock', async () => {
    const w = world();
    const result = askInstallInSession('conv-1', request, requester, w.dependencies as never);
    await flush();
    expect(w.asked[0]?.options.signal).toBeUndefined();
    w.answer('timeout');
    await expect(result).resolves.toEqual({ outcome: 'timeout' });
    expect(w.closed).toEqual([w.asked[0]!.request.itemId]);
  });

  it("the agent's call goes away (its turn stopped): the ask is withdrawn, not left for nobody", async () => {
    const w = world();
    const call = new AbortController();
    const result = askInstallInSession('conv-1', request, requester, w.dependencies as never, call.signal);
    await flush();
    call.abort();
    await expect(result).resolves.toEqual({ outcome: 'dismissed' });
    expect(w.asked[0]?.options.signal?.aborted).toBe(true);
  });

  it('no such session here: this window alone asks, nothing sent to a session', async () => {
    const w = world({ window: async () => ({ outcome: 'confirmed' }) });
    w.dependencies.timeline = async () => ({ ask: async () => 'unavailable' as const, respond: vi.fn() }) as never;
    await expect(askInstallInSession('conv-1', request, requester, w.dependencies as never)).resolves.toEqual({ outcome: 'confirmed' });
    expect(w.responses).toEqual([]);
  });

  it('a Gugu server has no window: the session’s approval is the only ask', async () => {
    const w = world();
    vi.mocked(log.warn).mockClear();
    const result = askInstallInSession('conv-1', request, requester, { ...w.dependencies, window: null } as never);
    await flush();
    w.answer({ optionId: 'decline', by: 'phone' });
    await expect(result).resolves.toEqual({ outcome: 'declined' });
    expect(w.windows).toEqual([]);
    // No sheet here is not a failure of one: nothing about a window is logged on a server.
    expect(vi.mocked(log.warn)).not.toHaveBeenCalled();
  });
});

// The App's card is in the chat before the ask is answered (`app_install { market, chat_id }`): installing from it, on a
// sheet that showed the same manifest, answers the agent's ask — and tells an agent whose ask had already run out.
describe('an install agreed to on the App\'s card', () => {
  const pending = (itemId: string, request: Record<string, unknown>, source = 'app-install') =>
    [itemId, { request: { itemId, origin: { source, payload: { request } } }, answered: vi.fn(), withdraw: vi.fn(), detach: vi.fn() }] as never;
  const reader = { manifestDigest: 'digest-card', id: 'reader', name: 'Reader', version: '1.2.0' };

  it('answers the asks about that manifest, as an install with its fingerprint, and leaves every other ask asked', async () => {
    const { installedFromCard } = await import('./consent-in-session');
    const { hostAsks } = await import('../asks/host-asks');
    hostAsks.set('session-a', new Map([
      pending('same', { manifest: { id: 'reader' }, manifestDigest: 'digest-card' }),
      pending('newer', { manifest: { id: 'reader' }, manifestDigest: 'digest-card2' }),
      pending('fork', { manifest: { id: 'reader' }, manifestDigest: 'digest-card', removeVariant: { name: 'mine', active: true } }),
    ]));
    hostAsks.set('session-b', new Map([
      pending('other-kind', { manifestDigest: 'digest-card' }, 'device-capability'),
      pending('same-too', { manifest: { id: 'reader' }, manifestDigest: 'digest-card' }),
    ]));
    const respond = vi.fn(async (_input: Record<string, unknown>) => ({ ok: true, value: { accepted: true } }));
    const tell = vi.fn(async () => undefined);
    try {
      await installedFromCard(reader, { timeline: async () => ({ ask: vi.fn(), respond }) as never, tell, now: Date.now });
    } finally {
      hostAsks.clear();
    }
    expect(respond.mock.calls.map(([input]) => input)).toEqual([
      { conversationId: 'session-a', itemId: 'same', kind: 'permission', optionId: 'install', digest: 'digest-card', by: 'card' },
      { conversationId: 'session-b', itemId: 'same-too', kind: 'permission', optionId: 'install', digest: 'digest-card', by: 'card' },
    ]);
    expect(tell).not.toHaveBeenCalled();
  });

  it('reads no timeline and tells nobody when nothing waited on that manifest', async () => {
    const { installedFromCard } = await import('./consent-in-session');
    const timeline = vi.fn();
    const tell = vi.fn(async () => undefined);
    await installedFromCard({ ...reader, manifestDigest: 'digest-nobody' }, { timeline: timeline as never, tell, now: Date.now });
    expect(timeline).not.toHaveBeenCalled();
    expect(tell).not.toHaveBeenCalled();
  });

  it('tells the session whose ask ran out that the App is here now, once, and only for that manifest', async () => {
    const { installedFromCard } = await import('./consent-in-session');
    const w = world();
    const outcome = askInstallInSession('session-late', { ...(request as object), manifestDigest: 'digest-late' } as never, requester, w.dependencies as never);
    await vi.waitFor(() => expect(w.asked).toHaveLength(1));
    w.answer('timeout');
    expect(await outcome).toEqual({ outcome: 'timeout' });
    const requestId = w.asked[0]!.request.itemId;
    const timeline = vi.fn();
    const tell = vi.fn(async (_sessionId: string, _requestId: string, _result: unknown) => undefined);
    const late = { manifestDigest: 'digest-late', id: 'reader', name: 'Reader', version: '1.2.0' };

    await installedFromCard({ ...late, manifestDigest: 'digest-other' }, { timeline: timeline as never, tell, now: Date.now });
    expect(tell).not.toHaveBeenCalled();
    await installedFromCard(late, { timeline: timeline as never, tell, now: Date.now });
    expect(tell).toHaveBeenCalledExactlyOnceWith('session-late', requestId, expect.objectContaining({ installed: true, outcome: 'installed_from_card', id: 'reader', version: '1.2.0' }));
    // Nothing was approved late: no ask was answered.
    expect(timeline).not.toHaveBeenCalled();
    await installedFromCard(late, { timeline: timeline as never, tell, now: Date.now });
    expect(tell).toHaveBeenCalledOnce();
  });

  it('forgets a request that ran out more than a day ago', async () => {
    const { installedFromCard } = await import('./consent-in-session');
    const w = world();
    const outcome = askInstallInSession('session-old', { ...(request as object), manifestDigest: 'digest-old' } as never, requester, w.dependencies as never);
    await vi.waitFor(() => expect(w.asked).toHaveLength(1));
    w.answer('timeout');
    await outcome;
    const tell = vi.fn(async () => undefined);
    await installedFromCard({ manifestDigest: 'digest-old', id: 'reader', name: 'Reader', version: '1.2.0' },
      { timeline: vi.fn() as never, tell, now: () => Date.now() + 25 * 60 * 60 * 1000 });
    expect(tell).not.toHaveBeenCalled();
  });
});
