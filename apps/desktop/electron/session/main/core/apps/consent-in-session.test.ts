// D-31 (owner 10-06「怎么符合用户思维和操作路径怎么来」; L11 复核 67): an agent's App install is asked as an approval on its
// session's timeline — wherever the person follows it, a chat-UI session or a terminal one — and in this window too, raised in
// front of them only when they are at this computer (125 10-06: the in-use branch is checked here and with the main-process
// hook, never by raising a window on mac1). Only an install answered on a sheet that showed it is taken.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./app-bridge-relay', () => ({ requestAppInstallConsent: vi.fn(), closeAppInstallConsent: vi.fn() }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const { askInstallInSession } = await import('./consent-in-session');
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
  options: { onOpened?: () => void; signal?: AbortSignal; refuse?: (answer: { optionId: string; digest?: string }) => string | null };
};
type Answer = { optionId: string; by: string; digest?: string } | 'withdrawn' | 'timeout' | 'unavailable';

/** The session timeline as ask / respond see it: `answer` settles the ask as a surface's respond would. */
function world(options: { window?: (request: unknown) => Promise<{ outcome: string }> } = {}) {
  const asked: Asked[] = [];
  let answer: (result: Answer) => void = () => undefined;
  const responses: Record<string, unknown>[] = [];
  const timeline = {
    ask: (sessionId: string, ask: Asked['request'], opts: Asked['options']) => {
      asked.push({ sessionId, request: ask, options: opts });
      opts.onOpened?.();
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
    expect(w.windows[0]).toMatchObject({ request: { requestId: ask.itemId, requester }, raise: true });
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

  it('opens a private pointer to this exact Ask and accepts a single decline', async () => {
    const w = world();
    const post = vi.fn();
    const destination = { chatId: 'room', agentUserId: requester.agentUserId, post };
    const result = askInstallInSession('conv-1', request, requester, w.dependencies as never, undefined, destination);
    await flush();
    const { itemId, origin } = w.asked[0]!.request;
    expect(origin.payload).toMatchObject({ approvalChatId: 'room', request: { requestId: itemId } });
    expect(post).toHaveBeenCalledExactlyOnceWith(itemId, 'Reader', requester.name);
    w.answer({ optionId: 'decline', by: 'desktop' });
    await expect(result).resolves.toEqual({ outcome: 'declined' });
    expect(w.closed).toEqual([itemId]);
    await expect(askInstallInSession('conv-1', request, requester, w.dependencies as never, undefined,
      { ...destination, agentUserId: 'another' })).rejects.toThrow('calling agent');
    expect(post).toHaveBeenCalledTimes(1);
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

describe('an install agreed to on the App\'s card', () => {
  const pending = (itemId: string, request: Record<string, unknown>, source = 'app-install') =>
    [itemId, { request: { itemId, origin: { source, payload: { request } } }, answered: vi.fn(), withdraw: vi.fn(), detach: vi.fn() }] as never;
  const reader = { manifestDigest: 'digest-card', id: 'reader', name: 'Reader', version: '1.2.0' };

  it('a shared installer cannot approve either of two live requests for the same manifest', async () => {
    const { installedFromCard } = await import('./consent-in-session');
    const { hostAsks } = await import('../asks/host-asks');
    const tell = vi.fn();
    for (const id of ['session-a', 'session-b']) hostAsks.set(id, new Map([pending(id, reader)]));
    try {
      await installedFromCard(reader, { tell, now: Date.now });
      for (const id of ['session-a', 'session-b']) expect(hostAsks.get(id)?.get(id)?.answered).not.toHaveBeenCalled();
      expect(tell).not.toHaveBeenCalled();
    } finally {
      for (const id of ['session-a', 'session-b']) hostAsks.delete(id);
    }
  });

  it('tells the session whose ask ran out that the App is here now, once, and only for that manifest', async () => {
    const { installedFromCard } = await import('./consent-in-session');
    const w = world();
    const outcome = askInstallInSession('session-late', { ...(request as object), manifestDigest: 'digest-late' } as never, requester, w.dependencies as never);
    await vi.waitFor(() => expect(w.asked).toHaveLength(1));
    w.answer('timeout');
    expect(await outcome).toEqual({ outcome: 'timeout' });
    const requestId = w.asked[0]!.request.itemId;
    const tell = vi.fn(async (_sessionId: string, _requestId: string, _result: unknown) => undefined);
    const late = { manifestDigest: 'digest-late', id: 'reader', name: 'Reader', version: '1.2.0' };

    await installedFromCard({ ...late, manifestDigest: 'digest-other' }, { tell, now: Date.now });
    expect(tell).not.toHaveBeenCalled();
    await installedFromCard(late, { tell, now: Date.now });
    expect(tell).toHaveBeenCalledExactlyOnceWith('session-late', requestId, expect.objectContaining({ installed: true, outcome: 'installed_from_card', id: 'reader', version: '1.2.0' }));
    await installedFromCard(late, { tell, now: Date.now });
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
      { tell, now: () => Date.now() + 25 * 60 * 60 * 1000 });
    expect(tell).not.toHaveBeenCalled();
  });
});

describe('which process has a window to draw the sheet in', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.doUnmock('../session-extension-services'); });

  it.each([
    ['an account’s own process of this computer', 'desktop', 1],
    ['a Gugu server', 'server', 0],
  ])('%s', async (_name, kind, sheets) => {
    vi.resetModules();
    vi.stubEnv('GUGU_SERVER_MODE', '1');
    vi.stubEnv('GUGU_DEVICE_KIND', kind);
    vi.doMock('../session-extension-services', () => ({ consentTimeline: async () => ({ ask: async () => 'withdrawn' }) }));
    const relay = await import('./app-bridge-relay');
    vi.mocked(relay.requestAppInstallConsent).mockReset().mockReturnValue(new Promise(() => undefined));
    vi.mocked(relay.closeAppInstallConsent).mockResolvedValue(undefined);
    const fresh = await import('./consent-in-session');
    await fresh.askInstallInSession('conv-1', request, requester);
    expect(relay.requestAppInstallConsent).toHaveBeenCalledTimes(sheets);
  });
});
