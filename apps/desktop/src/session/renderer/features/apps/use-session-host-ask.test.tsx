// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settlement } from '@gugu/session-core/session-record/contract';
import type { DeviceCapabilityAsk } from '@shared/device-capability-ask';
import { i18n } from '@/i18n';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { useHostAskBand, useSessionHostAsk } from './use-session-host-ask';

const mocks = vi.hoisted(() => ({
  snapshot: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn(), respond: vi.fn(), toast: vi.fn(), sheet: vi.fn(),
  route: vi.fn(), restore: vi.fn(), machineId: null as string | null, link: (_open: boolean) => {},
  listen: vi.fn(),
}));
vi.mock('@renderer/lib/electron-api', async (original) => ({
  ...await original<typeof import('@renderer/lib/electron-api')>(),
  onLocalHostLinkChange: (changed: (open: boolean) => void) => {
    mocks.link = changed;
    return () => undefined;
  },
}));
vi.mock('@renderer/lib/ipc', () => ({
  onMachineEvent: (machine: string | null, event: { name: string }) => { mocks.listen(machine, event.name); return () => {} },
  rpc: { sessionTimeline: { sessionRespond: mocks.respond } },
  rpcOn: (owner: string | null) => ({ sessionTimeline: {
    sessionRespond: (input: unknown) => { mocks.route(owner); return mocks.respond(input); },
    sessionSnapshot: mocks.snapshot, sessionSubscribe: mocks.subscribe, sessionUnsubscribe: mocks.unsubscribe,
  } }),
}));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => mocks.machineId } }));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { device: () => ({ label: 'Build desktop' }) } }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: mocks.toast }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: translateSessionMessage }) }));
vi.mock('@renderer/utils/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('./install-consent', () => ({ askInShell: mocks.sheet, installConsentPrompt: () => ({ title: 'Install Reader?' }) }));
vi.mock('@shared/extensions/manifest', async (original) => ({
  ...await original<typeof import('@shared/extensions/manifest')>(),
  safeParseExtensionManifest: (manifest: unknown) => ({ ok: true, manifest }),
}));

const ask: Settlement = {
  itemId: 'ask-1', state: 'pending', optionId: null, resolvedBy: null, resolvedAt: null,
  options: [{ optionId: 'install', name: 'Install' }, { optionId: 'decline', name: 'Decline' }],
  origin: { source: 'app-install', payload: { request: {
    requestId: 'ask-1', sourceDir: '/tmp/reader', manifest: { id: 'reader', name: 'Reader' },
    manifestDigest: 'reader-digest', revokedPermissions: [], given: { first: true },
  } } },
};
let root: Root;
let container: HTMLDivElement;
let band: ReturnType<typeof useHostAskBand>;
function Probe({ held, id = 'session-1' }: { id?: string; held?: Readonly<Record<string, Settlement>> }) {
  band = useHostAskBand(id, { status: 'needs_user', detail: 'approval' }, held, note => mocks.restore(id, note));
  return null;
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.machineId = null;
  await i18n.changeLanguage('en-US');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.snapshot.mockResolvedValue({ ok: true, value: { settlements: [ask], cursor: {} } });
  mocks.subscribe.mockResolvedValue(undefined);
  mocks.unsubscribe.mockResolvedValue(undefined);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<Probe />));
  expect(band).not.toBeNull();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('session approval band response feedback', () => {
  it('sends a desktop denial note with the exact host item', async () => {
    mocks.respond.mockResolvedValue({ ok: true, value: { accepted: true, settlement: { ...ask, state: 'resolved' } } });
    await act(async () => band!.resolve('decline', 'Try another way'));
    expect(mocks.respond).toHaveBeenCalledExactlyOnceWith({
      conversationId: 'session-1', itemId: 'ask-1', kind: 'permission', by: 'desktop', optionId: 'decline', note: 'Try another way',
    });
    expect(mocks.sheet).not.toHaveBeenCalled();
  });

  it('sends a whole ID-shaped note unchanged on the local ask channel', async () => {
    const note = '22222222-2222-4222-8222-222222222222';
    mocks.respond.mockResolvedValueOnce({ ok: true, value: { accepted: true } });
    await act(async () => band!.resolve('decline', note));
    expect(mocks.route).toHaveBeenCalledExactlyOnceWith(null);
    expect(mocks.respond).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ conversationId: 'session-1', note }));
  });

  it.each(['note_not_sent', 'note_uncertain'])('only restores a rejected note, into its original session (%s)', async code => {
    const reply = Promise.withResolvers<unknown>();
    mocks.respond.mockReturnValueOnce(reply.promise);
    const answer = band!.resolve('decline', '/clear');
    await act(async () => root.render(<Probe id="session-2" />));
    reply.resolve({ ok: false, error: { code, message: 'delivery failed' } });
    await answer;
    if (code === 'note_not_sent') expect(mocks.restore).toHaveBeenCalledExactlyOnceWith('session-1', '/clear');
    else expect(mocks.restore).not.toHaveBeenCalled();
  });

  it('shows the host message when the answer is refused', async () => {
    const code = 'host_ask_refused';
    const message = 'The host refused this install answer';
    mocks.respond.mockResolvedValue({ ok: false, error: { code, message } });
    await act(async () => band!.resolve('decline'));
    expect(mocks.respond).toHaveBeenCalledWith({
      conversationId: 'session-1', itemId: 'ask-1', kind: 'permission', by: 'desktop', optionId: 'decline',
    });
    expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({ title: message, variant: 'destructive' });
  });

  it.each([
    ['en-US', null, 'This computer no longer has this agent'],
    ['en-US', 'remote-machine', 'Build desktop no longer has this agent'],
    ['zh-CN', null, '本机 上已不存在此智能体'],
  ])('uses the viewing locale %s and device %s for a missing session', async (locale, machineId, title) => {
    await i18n.changeLanguage(locale);
    mocks.machineId = machineId;
    await act(async () => root.render(<Probe />));
    mocks.respond.mockResolvedValue({ ok: false, error: {
      code: 'session_not_found', message: '这台机器上没有会话 session-private-id',
    } });
    await act(async () => band!.resolve('decline'));
    expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({ title, variant: 'destructive' });
  });

  it.each([true, false])('keeps a resolved answer silent (accepted=%s)', async (accepted) => {
    mocks.respond.mockResolvedValue({ ok: true, value: { accepted, settlement: { ...ask, state: 'resolved' } } });
    await act(async () => band!.resolve('decline'));
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('keeps the no-longer-waiting notice for a withdrawn ask', async () => {
    mocks.respond.mockResolvedValue({ ok: true, value: { accepted: false, settlement: { ...ask, state: 'cancelled' } } });
    await act(async () => band!.resolve('decline'));
    expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({ title: 'This request has ended. Nothing was installed.' });
  });

  it('keeps transport errors on the same destructive toast path', async () => {
    mocks.respond.mockRejectedValue(new Error('Host disconnected'));
    await act(async () => band!.resolve('decline'));
    expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({ title: 'Host disconnected', variant: 'destructive' });
  });

  it('closing the install sheet sends no answer and shows no error', async () => {
    mocks.sheet.mockResolvedValue({ outcome: 'dismissed' });
    await act(async () => band!.resolve('install'));
    expect(mocks.respond).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
  });
});

// An account's process started again holds none of this page's subscriptions (machine-clients.ts onMachineReconnected).
it('reads and subscribes again once the machine’s host is back', async () => {
  expect(mocks.subscribe).toHaveBeenCalledTimes(1);
  mocks.snapshot.mockResolvedValue({ ok: true, value: { settlements: [{ ...ask, itemId: 'ask-2' }], cursor: {} } });
  await act(async () => mocks.link(false));
  expect(mocks.subscribe).toHaveBeenCalledTimes(1);
  await act(async () => mocks.link(true));
  expect(mocks.subscribe).toHaveBeenCalledTimes(2);
  expect(mocks.unsubscribe).toHaveBeenCalledExactlyOnceWith({ subscriptionId: mocks.subscribe.mock.calls[0]![0].subscriptionId });
  expect(band).toMatchObject({ request: { requestId: 'ask-2' } });
});

// A subscription id names no machine: heard anywhere but on the session's own line, that desktop's pushes never arrive.
it('hears another desktop’s session on that machine’s line', async () => {
  mocks.machineId = 'remote-machine';
  await act(async () => root.render(<Probe id="session-2" />));
  const { subscriptionId } = mocks.subscribe.mock.calls.at(-1)![0];
  expect(mocks.listen).toHaveBeenLastCalledWith('remote-machine', expect.stringContaining(subscriptionId));
});

describe('an ask the page already follows', () => {
  it('reads the agent question off the settlements it is given and follows nothing more on the machine', async () => {
    const question = {
      ...ask, itemId: 'question-1', kind: 'question', origin: { source: 'agent-question', payload: {} },
      questions: [{ question: 'Which one?', header: 'Pick', multiSelect: false, options: [{ optionId: 'a', label: 'A' }] }],
    } as unknown as Settlement;
    let held: Settlement | null = null;
    function HeldProbe({ settlements }: { settlements: Record<string, Settlement> }) {
      held = useSessionHostAsk('session-2', ['agent-question'], true, settlements);
      return null;
    }
    mocks.snapshot.mockClear();
    mocks.subscribe.mockClear();
    const heldRoot = createRoot(document.createElement('div'));
    await act(async () => heldRoot.render(<HeldProbe settlements={{ [question.itemId]: question }} />));
    expect(held).toMatchObject({ itemId: 'question-1' });
    await act(async () => heldRoot.render(<HeldProbe settlements={{}} />));
    expect(held).toBeNull();
    expect(mocks.snapshot).not.toHaveBeenCalled();
    expect(mocks.subscribe).not.toHaveBeenCalled();
    act(() => heldRoot.unmount());
  });

  it('shows the App install the feed holds before the status says it waits, and follows nothing more on the machine', async () => {
    let held: ReturnType<typeof useHostAskBand> = null;
    function HeldBand({ settlements }: { settlements: Record<string, Settlement> }) {
      held = useHostAskBand('session-2', { status: 'working', detail: null }, settlements, mocks.restore);
      return null;
    }
    mocks.snapshot.mockClear();
    mocks.subscribe.mockClear();
    const heldRoot = createRoot(document.createElement('div'));
    await act(async () => heldRoot.render(<HeldBand settlements={{ [ask.itemId]: ask }} />));
    expect(held).toMatchObject({ request: { requestId: 'ask-1' } });
    await act(async () => heldRoot.render(<HeldBand settlements={{ [ask.itemId]: { ...ask, state: 'resolved', optionId: 'decline' } }} />));
    expect(held).toBeNull();
    expect(mocks.snapshot).not.toHaveBeenCalled();
    expect(mocks.subscribe).not.toHaveBeenCalled();
    act(() => heldRoot.unmount());
  });
});

describe('device capabilities held by the session', () => {
  it('answers a valid capability directly without an install sheet or another timeline read', async () => {
    const capability = {
      group: 'clipboard',
      groupTitle: { 'en-US': 'Clipboard' },
      action: 'read',
      requester: { name: 'Example Agent', agentUserId: null },
    } satisfies DeviceCapabilityAsk;
    const permission: Settlement = {
      ...ask,
      itemId: 'capability-1',
      origin: { source: 'device-capability', payload: capability },
      options: [{ optionId: 'allow', name: 'Allow' }, { optionId: 'decline', name: 'Decline' }],
    };
    mocks.machineId = 'remote-machine';
    mocks.snapshot.mockClear();
    mocks.subscribe.mockClear();
    await act(async () => root.render(<Probe held={{ [permission.itemId]: permission }} />));

    expect(band?.request.title).toContain('Clipboard');
    expect(band?.request.title).toContain('Example Agent');
    expect(band?.request.title).toContain('Build desktop');
    expect(band?.request.options.map(option => option.optionId)).toEqual(['allow', 'decline']);
    await act(async () => band?.resolve(null));
    expect(mocks.respond).not.toHaveBeenCalled();

    mocks.respond.mockResolvedValue({ ok: true, value: { accepted: true, settlement: { ...permission, state: 'resolved' } } });
    await act(async () => band?.resolve('allow'));

    expect(mocks.respond).toHaveBeenCalledExactlyOnceWith({
      conversationId: 'session-1', itemId: 'capability-1', kind: 'permission', by: 'desktop', optionId: 'allow',
    });
    expect(mocks.sheet).not.toHaveBeenCalled();
    expect(mocks.snapshot).not.toHaveBeenCalled();
    expect(mocks.subscribe).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('does not present an approval when the capability payload lacks its identity', async () => {
    const incomplete: Settlement = {
      ...ask,
      origin: { source: 'device-capability', payload: { group: 'clipboard' } },
    };

    await act(async () => root.render(<Probe held={{ [incomplete.itemId]: incomplete }} />));

    expect(band).toBeNull();
    expect(mocks.respond).not.toHaveBeenCalled();
    expect(mocks.sheet).not.toHaveBeenCalled();
  });
});
