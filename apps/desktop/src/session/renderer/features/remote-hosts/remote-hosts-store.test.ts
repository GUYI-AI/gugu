// @vitest-environment jsdom
import type { SshLinkFailure } from '../../../../../shared/ssh-link';
import { remoteLinkFacts, reportedSshUpdate } from '@/lib/sshLinkOnline';
import { machineNotice } from './machine-notice';
import { describe, expect, it, vi } from 'vitest';
import { runInAction } from 'mobx';
import { installRemoteHostsBridge, type RemoteHostDevice } from '@/session/shared/remote-hosts';
import {
  RemoteHostsStore,
  deviceIdFromRemoteKey,
  dialsAfter,
  isRemoteKey,
  linkNeedsReopen,
  machineConnectionState as machineConnectionStateAt,
  remoteSessionKey,
} from './remote-hosts-store';

const machineConnectionState = (state: Parameters<typeof machineConnectionStateAt>[0]) => machineConnectionStateAt(state, null, Date.now());

const device = (overrides: Partial<RemoteHostDevice> = {}): RemoteHostDevice => ({
  id: 'dev-1',
  label: 'Linux 3',
  isOnline: true,
  platform: 'linux',
  lastSeenAt: null,
  sessionDigest: null,
  directTerminal: true,
  ...overrides,
});

it('warns with the device when session locations cannot be read, while retaining the project inventory', async () => {
  const ipc = await import('@renderer/lib/ipc');
  const { appState } = await import('@renderer/lib/stores/app-state');
  const { log } = await import('@renderer/utils/logger');
  const failure = new Error('session directory unavailable');
  const rpc = vi.spyOn(ipc, 'rpcOn').mockReturnValue({
    projects: { getProjects: vi.fn(async () => []) },
    app: { getHomeDirectory: vi.fn(async () => '/home/test') },
    sessionTimeline: { sessionsList: vi.fn(async () => { throw failure; }) },
  } as unknown as ReturnType<typeof ipc.rpcOn>);
  const sync = vi.spyOn(appState.projects, 'syncMachineProjects').mockImplementation(() => {});
  const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
  try {
    await new RemoteHostsStore().syncProjects('unreadable-device');
    expect(warn).toHaveBeenCalledWith('[machines] 读那台机器的会话列表失败', {
      deviceId: 'unreadable-device', error: String(failure),
    });
    expect(sync).toHaveBeenCalledWith('unreadable-device', []);
  } finally {
    rpc.mockRestore(); sync.mockRestore(); warn.mockRestore();
  }
});

describe('machine picker projection', () => {
  it('shares one representative per remote machine while preserving configuration routes and following removals', () => {
    const store = new RemoteHostsStore();
    store.start();
    let listed = [
      device({ id: 'old', machineId: 'remote', label: 'Previous install', isOnline: false, directTerminal: false }),
      device({ id: 'active', machineId: 'remote', label: 'Current install', directTerminal: false }),
      device({ id: 'local-other-version', machineId: 'local', directTerminal: false }),
      device({ id: 'local-current', machineId: 'local', isCurrentMachine: true, isOnline: false, directTerminal: false }),
      device({ id: 'assistant', machineId: 'home', cloudComputerHost: true, directTerminal: false }),
      device({ id: 'other', machineId: 'different-hardware', label: 'Current install', directTerminal: false }),
    ];
    const listeners = new Set<() => void>();
    const off = installRemoteHostsBridge({
      listDevices: () => listed,
      subscribeDevices: (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener)),
      pickFolder: async () => null,
    } as never);
    try {
      expect(store.pickableMachineIds('en')).toEqual(['active', 'other']);
      expect([...store.hosts.keys()]).toEqual(listed.map(device => device.id));
      expect(store.device('old')?.label).toBe('Previous install');

      listed = listed.filter(device => device.id !== 'old');
      listeners.forEach(listener => listener());
      expect(store.pickableMachineIds('en')).toEqual(['active', 'other']);
      expect(store.device('old')).toBeNull();

      listed = listed.filter(device => device.id !== 'active');
      listeners.forEach(listener => listener());
      expect(store.pickableMachineIds('en')).toEqual(['other']);
      listeners.forEach(listener => listener());
      expect(store.pickableMachineIds('en')).toEqual(['other']);
      expect(store.device('active')).toBeNull();
    } finally {
      off();
    }
  });
});

describe('a machine this computer is not linked to', () => {
  it('the projects its heartbeat digest lists resolve to it, though it never answered this computer', async () => {
    const { machineRegistry } = await import('@renderer/lib/machine-routing');
    const project = '5688b67b-9c70-4e8d-b2b3-79008729d541';
    const digest = [{ conversationId: '9d5b2497-31e7-437a-9daa-03f6c2ab8712', projectId: project, projectName: 'shop', title: 'Count 1 to 400 with sleep', harness: 'codex', agentStatus: 'idle', lastInteractedAt: null, supported: true }];
    const store = new RemoteHostsStore();
    store.start();
    const off = installRemoteHostsBridge({
      listDevices: () => [device({ id: 'dev-unlinked', isOnline: false, directTerminal: false, sessionDigest: digest as never })],
      subscribeDevices: () => () => {},
      pickFolder: async () => null,
    } as never);
    try {
      expect(store.sessionsOf('dev-unlinked').sessions.map((session) => session.projectId)).toEqual([project]);
      expect(machineRegistry.machineOf(project)).toBe('dev-unlinked');
    } finally {
      off();
    }
  });
});

describe('侧栏那颗点:设备状况 + 到它任务页宿主的线(#6264 一套工作台)', () => {
  it('连上了 = 已连接;第一次连着还没拿到清单 = 正在连接', () => {
    expect(machineConnectionState({ device: device(), link: 'open', synced: true })).toBe('connected');
    expect(machineConnectionState({ device: device(), link: 'connecting', synced: false })).toBe('connecting');
  });

  it('连上过、线断了(在线却问不通)= 重连中;离线 = 离线', () => {
    expect(machineConnectionState({ device: device(), link: 'closed', synced: true })).toBe('reconnecting');
    expect(machineConnectionState({ device: device({ isOnline: false }), link: 'closed', synced: true })).toBe('offline');
  });

  it('#137 连上过的机器断了:每一次重连在飞(connecting)也是重连中,❌ 翻回已连接再翻回来', () => {
    // 机器停了之后到心跳租约过期的两分钟里,线在 closed(等退避)与 connecting(拨)之间来回走,读数不许跟着跳
    for (const link of ['closed', 'connecting'] as const) {
      expect(machineConnectionState({ device: device(), link, synced: true }), link).toBe('reconnecting');
      expect(machineConnectionState({ device: device({ isOnline: false }), link, synced: true }), link).toBe('offline');
    }
  });

  it('#137 没连上过的机器线没通:一直是正在连接,❌ 读成已连接', () => {
    for (const link of ['closed', 'connecting'] as const) {
      expect(machineConnectionState({ device: device(), link, synced: false }), link).toBe('connecting');
    }
  });

  it('那台机器上的咕咕 server 太旧(还不会一套工作台)= 版本太旧,❌ 退回旧界面', () => {
    expect(machineConnectionState({ device: device(), link: 'tooOld', synced: false })).toBe('outdated');
  });

  it('#6264 远程 SSH 的机器太旧(d22 原装 0.2.131):行状态是「版本太旧」,❌ 永远「重连中」', () => {
    // 设备连接开出太旧、正在替它升级
    expect(machineConnectionState({ device: device({ sshLink: 'updating' }), link: 'closed', synced: true })).toBe('updating');
    // 会话页宿主说太旧(SessionHostTooOldError),同时正在替它升级:说更具体的那个
    expect(machineConnectionState({ device: device({ sshLink: 'updating' }), link: 'tooOld', synced: false })).toBe('updating');
    // 升级没成
    expect(machineConnectionState({ device: device({ sshLink: 'updateFailed' }), link: 'closed', synced: true })).toBe('update-failed');
    expect(machineConnectionState({ device: device({ sshLink: 'outdated' }), link: 'closed', synced: true })).toBe('outdated');
    // 远程隧道的机器太旧:照旧「版本太旧,空闲时自动更新」
    expect(machineConnectionState({ device: device({ directTerminal: false }), link: 'tooOld', synced: false })).toBe('outdated');
  });

  it('远程 SSH 要先登录:只看 SSH 那一条', () => {
    expect(machineConnectionState({ device: device({ sshLink: 'signInRequired' }), link: 'closed', synced: false })).toBe('sign-in');
  });
});

describe('protocol mismatch is terminal while the peer heartbeat remains online', () => {
  it.each(['desktop-too-old', 'server-too-old'] as const)('%s does not remain Connecting', kind => {
    expect(machineConnectionState({ device: device({ notices: [{ kind }] }), link: 'connecting', synced: false }))
      .toBe('outdated');
  });
});

describe('#137 重连提示里「第几次」的数', () => {
  it('每次从没在拨进到在拨算一次;同一次拨里线状态重复通知不算;连通了清零', () => {
    let dials = 0;
    const walk = (links: Array<'connecting' | 'closed' | 'open'>) => {
      let previous: 'connecting' | 'closed' | 'open' | null = null;
      return links.map((link) => {
        dials = dialsAfter(dials, previous, link);
        previous = link;
        return dials;
      });
    };
    expect(walk(['connecting', 'connecting', 'closed', 'connecting', 'closed', 'connecting', 'closed'])).toEqual([1, 1, 1, 2, 2, 3, 3]);
    expect(walk(['open'])).toEqual([0]);
  });

  it('那台机器读成离线时线还在隔一会儿拨:那些不算;回来之后从第一次数起,❌「第 125 次尝试」', () => {
    let dials = 3;
    let previous: 'connecting' | 'closed' | null = 'closed';
    for (const link of ['connecting', 'closed', 'connecting', 'closed'] as const) {
      dials = dialsAfter(dials, previous, link, false);
      previous = link;
    }
    expect(dials).toBe(0);
    expect(dialsAfter(dials, previous, 'connecting', true)).toBe(1);
  });

  it('设备行读成离线的那一刻就清零(没有线的通知也一样)', () => {
    const store = new RemoteHostsStore();
    store.start();
    let listed = [device({ id: 'dev-count' })];
    const listeners = new Set<() => void>();
    const off = installRemoteHostsBridge({
      listDevices: () => listed,
      subscribeDevices: (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener)),
      pickFolder: async () => null,
    } as never);
    try {
      store.dials.set('dev-count', 8);
      listed = [device({ id: 'dev-count', isOnline: false, directTerminal: false })];
      listeners.forEach((listener) => listener());
      expect(store.dialsSinceOpen('dev-count')).toBe(0);
    } finally {
      off();
    }
  });
});

describe('心跳说那台机器在时,线要不要现在重开', () => {
  const client = (state: 'open' | 'closed' | 'connecting', appVersion: string | null) => ({
    state: () => state,
    hello: () => ({ protocol: 3, appVersion }),
  });

  it('断着的线照旧重开', () => {
    expect(linkNeedsReopen(device(), 'closed', client('closed', null))).toBe(true);
  });

  it('does not reopen a rejected viewer version on every online heartbeat', () => {
    expect(linkNeedsReopen(device({ notices: [{ kind: 'desktop-too-old' }] }), 'closed', client('closed', null))).toBe(false);
    // An upgraded peer that no longer requires a newer viewer can reconnect normally.
    expect(linkNeedsReopen(device({ notices: [] }), 'closed', client('closed', null))).toBe(true);
  });

  it('对面太旧、设备行报的版本已经换了(咕咕 server 换完版):开着的旧线扔掉重开,❌ 等下一拍心跳', () => {
    expect(linkNeedsReopen(device({ version: '0.2.53' }), 'tooOld', client('open', '0.2.52'))).toBe(true);
  });

  it('版本没变(一直不升级的旧机器)、有一边不报版本、或对面不旧:开着的线不动', () => {
    expect(linkNeedsReopen(device({ version: '0.2.52' }), 'tooOld', client('open', '0.2.52'))).toBe(false);
    expect(linkNeedsReopen(device({ version: null }), 'tooOld', client('open', '0.2.52'))).toBe(false);
    expect(linkNeedsReopen(device({ version: '0.2.53' }), 'tooOld', client('open', null))).toBe(false);
    expect(linkNeedsReopen(device({ version: '0.2.53' }), 'open', client('open', '0.2.52'))).toBe(false);
    expect(linkNeedsReopen(device({ version: '0.2.53' }), 'connecting', client('connecting', '0.2.52'))).toBe(false);
  });

  it('刚从离线回来:正在开的那一次是离线时发的(对面没人接,要等满超时),作废重开;没回来过的照旧等它', () => {
    expect(linkNeedsReopen(device(), 'connecting', client('connecting', null), true)).toBe(true);
    expect(linkNeedsReopen(device(), 'connecting', client('connecting', null), false)).toBe(false);
    expect(linkNeedsReopen(device(), 'open', client('open', null), true)).toBe(false);
  });
});

describe('键:机器选择器里认机器', () => {
  it('remote:<机器> 认得回机器', () => {
    expect(isRemoteKey(remoteSessionKey('dev-1'))).toBe(true);
    expect(deviceIdFromRemoteKey(remoteSessionKey('dev-1'))).toBe('dev-1');
    expect(isRemoteKey('p1')).toBe(false);
  });
});

describe('新建框用到的那几件(#6264)', () => {
  it('侧栏「+」的意图是被观察的:已经停在新建页时再点一次也看得见', async () => {
    const { autorun } = await import('mobx');
    const store = new RemoteHostsStore();
    const seen: Array<string | null> = [];
    const stop = autorun(() => {
      seen.push(store.newSessionTarget?.deviceId ?? null);
    });
    store.requestNewSession('dev-1');
    expect(seen.at(-1)).toBe('dev-1');
    expect(store.takeNewSessionTarget()).toEqual({ deviceId: 'dev-1' });
    expect(seen.at(-1)).toBeNull();
    stop();
  });

  it('「添加一台机器」只在宿主给了入口时才有', () => {
    const store = new RemoteHostsStore();
    store.start();
    const bridge = { listDevices: () => [], subscribeDevices: () => () => {}, pickFolder: async () => null };
    const plain = installRemoteHostsBridge(bridge as never);
    expect(store.canAddMachine).toBe(false);
    plain();
    const openAddMachine = vi.fn();
    const withAdd = installRemoteHostsBridge({ ...bridge, openAddMachine } as never);
    expect(store.canAddMachine).toBe(true);
    store.openAddMachine();
    expect(openAddMachine).toHaveBeenCalledTimes(1);
    withAdd();
  });
});

// #7016 @ 弹层与侧栏身份读会话目录,❌ 逐台机器去问:别的机器上的会话从目录来(行上带 agent id,名字与咕咕号
// 从身份缓存按 id 取);在线却还没读到会话列表的那台单独报出来,由弹层说「没读到」,❌ 拿空列表冒充「没有」。
describe('会话目录 → @ 与侧栏身份(directoryPeers)', () => {
  it('读到的那几台出行;在线却没读到的那台报「没读到」;读到了、真没有的那台 ❌ 报;离线的 ❌ 报', async () => {
    const { installIdentityDirectoryBridge, publishIdentityDirectory, publishProfileDirectory } = await import('@/lib/identityDirectoryBridge');
    installIdentityDirectoryBridge();
    const ensure = vi.fn();
    publishIdentityDirectory({ 'agent-b': { id: 'agent-b', display_name: 'Codex 8', gugu_number: 1208 } as never }, ensure);
    publishProfileDirectory({ 'agent-b': { id: 'agent-b' } as never });
    const store = new RemoteHostsStore();
    const { runInAction } = await import('mobx');
    const host = (id: string, isOnline: boolean, link: 'open' | 'connecting' | 'closed') =>
      runInAction(() => store.hosts.set(id, { device: device({ id, label: id, isOnline }), link, synced: link === 'open' }));
    host('dev-b', true, 'open');
    host('dev-c', true, 'connecting');
    host('dev-d', true, 'open');
    host('dev-e', false, 'closed');
    const session = (conversationId: string, agentUserId: string | null, harness = 'codex') =>
      ({ conversationId, harness, agent: agentUserId ? { userId: agentUserId } : null }) as never;
    runInAction(() => (store.directory = {
      'dev-b': { projects: [], sessions: [session('s-b1', 'agent-b'), session('s-b2', 'agent-unknown'), session('s-b3', null), session('s-b4', 'agent-b', 'claude'), session('s-b5', 'agent-b', 'future-harness')], cached: false, loading: false, error: null },
      'dev-d': { projects: [], sessions: [], cached: false, loading: false, error: null },
    }));

    const { peers, notRead } = store.directoryPeers();

    const codex8 = { users: { id: 'agent-b', display_name: 'Codex 8', gugu_number: 1208 } };
    // engine 按开户时同一个换法从 harness 换成 agent 类型(图标按它取);不认得的 harness 原样留着。
    expect(peers).toEqual([
      { sessionId: 's-b1', identity: codex8, engine: 'codex' },
      { sessionId: 's-b4', identity: codex8, engine: 'claude-code' },
      { sessionId: 's-b5', identity: codex8, engine: 'future-harness' },
    ]);
    // 身份缓存里还没有的那个 agent:交给缓存补取,这一轮不出行(❌ 拿 id 冒充名字)。
    expect(ensure).toHaveBeenCalledWith(['agent-unknown']);
    // 阴控:dev-c 在线、列表还没到 —— 必须报出来;dev-d 读到了、真的一条都没有,dev-e 离线,都不报。
    expect(notRead.map((d) => d.id)).toEqual(['dev-c']);

    const archivedAt = '2026-10-29T00:00:00Z';
    publishProfileDirectory({ 'agent-b': { id: 'agent-b', session_archived_at: archivedAt } as never });
    const archivedPeers = store.directoryPeers().peers;
    expect(archivedPeers).toHaveLength(3);
    expect(archivedPeers.every((peer) => peer.identity.users.session_archived_at === archivedAt)).toBe(true);
    publishProfileDirectory({ 'agent-b': { id: 'agent-b', session_archived_at: null } as never });
    expect(store.directoryPeers().peers).toEqual(peers);
    publishIdentityDirectory(null, null);
    publishProfileDirectory(null);
  });
});

describe('names in a reading that is not live', () => {
  it('are the agent identity\'s, so a rename made while the computer is away shows; a live reading says its own', async () => {
    const { installIdentityDirectoryBridge, publishIdentityDirectory } = await import('@/lib/identityDirectoryBridge');
    installIdentityDirectoryBridge();
    const store = new RemoteHostsStore();
    store.start();
    const digest = [{ conversationId: 's-away', projectId: 'p', projectName: 'p', title: 'old name', harness: 'codex', agentStatus: null, lastInteractedAt: null, supported: true, agentUserId: 'agent-a' }];
    runInAction(() => {
      store.hosts.set('away', { device: device({ id: 'away', isOnline: false, directTerminal: false, sessionDigest: digest }), link: 'closed', synced: false });
      store.hosts.set('here', { device: device({ id: 'here' }), link: 'open', synced: true });
      store.directory = { here: { projects: [], sessions: [{ conversationId: 's-here', projectId: 'p', title: 'live name', agent: { userId: 'agent-a' } }] as never, cached: false, loading: false, error: null } };
    });
    expect(store.session('away', 's-away')?.title).toBe('old name');
    publishIdentityDirectory({ 'agent-a': { id: 'agent-a', display_name: 'new name' } as never }, null);
    expect(store.session('away', 's-away')?.title).toBe('new name');
    expect(store.sessionsOf('away').sessions.map((session) => session.title)).toEqual(['new name']);
    expect(store.session('here', 's-here')?.title).toBe('live name');
    publishIdentityDirectory(null, null);
  });
});

describe('#7158 gugu.showSession: the row the task list draws for another machine\'s session (listedProject)', () => {
  it('opens a home-workspace task from live events or an offline digest with the existing machine alias', async () => {
    const { sidebarStore } = await import('@renderer/lib/stores/app-state');
    const { machineRegistry } = await import('@renderer/lib/machine-routing');
    const { runInAction } = await import('mobx');
    const store = new RemoteHostsStore();
    const home = '00000000-0000-4000-8000-000000000001';
    const row = (conversationId: string) => ({ conversationId, projectId: home, projectName: 'Tasks', title: 'task', harness: 'claude', runtime: 'acp' as const, agentStatus: null, lastInteractedAt: null, supported: true });
    runInAction(() => {
      store.hosts.set('home-live', { device: device({ id: 'home-live' }), link: 'open', synced: true });
      store.hosts.set('home-offline', { device: device({ id: 'home-offline', isOnline: false, sessionDigest: [row('off-task')] }), link: 'closed', synced: false });
      store.directory = { 'home-live': { projects: [], sessions: [row('live-task')], cached: false, loading: false, error: null } };
    });
    const before = sidebarStore.machines;
    sidebarStore.machines = {
      machineOf: (id) => machineRegistry.machineOf(id), label: () => null, homeDir: () => null,
      sessionsOf: (id) => store.sessionsOf(id), session: (id, conversationId) => store.session(id, conversationId),
    };
    try {
      expect(store.listedProject('live-task')).toBe(`${home}~home-live`);
      expect(store.listedProject('off-task')).toBe(`${home}~home-offline`);
      // A snapshot already translated at the RPC boundary stays translated once.
      runInAction(() => { store.directory = { 'home-live': { projects: [], sessions: [{ ...row('live-task'), projectId: `${home}~home-live` }], cached: false, loading: false, error: null } }; });
      expect(store.listedProject('live-task')).toBe(`${home}~home-live`);
    } finally {
      sidebarStore.machines = before;
    }
  });

  it('a listed row — live, or an offline machine\'s from its heartbeat — gives its project; one the list cannot place, none', async () => {
    const { sidebarStore } = await import('@renderer/lib/stores/app-state');
    const { runInAction } = await import('mobx');
    const store = new RemoteHostsStore();
    const HOME = '00000000-0000-4000-8000-000000000001';
    const digest = [{ conversationId: 's-off', projectId: 'p-off', projectName: 'off', title: 'off', harness: 'codex', agentStatus: null, lastInteractedAt: null, supported: true }];
    runInAction(() => {
      store.hosts.set('dev-b', { device: device({ id: 'dev-b' }), link: 'open', synced: true });
      store.hosts.set('dev-off', { device: device({ id: 'dev-off', isOnline: false, sessionDigest: digest }), link: 'closed', synced: false });
      store.directory = {
        'dev-b': { projects: [], sessions: [{ conversationId: 's-far', projectId: 'p-far' }, { conversationId: 's-home', projectId: HOME }] as never, cached: false, loading: false, error: null },
      };
    });
    // The sidebar's own reading of the machines (remoteHostsStore.start puts this one in): which project is on which machine.
    const before = sidebarStore.machines;
    sidebarStore.machines = {
      machineOf: (projectId) => ({ 'p-far': 'dev-b', 'p-off': 'dev-off' } as Record<string, string>)[projectId] ?? null,
      label: () => null,
      homeDir: () => null,
      sessionsOf: (deviceId) => store.sessionsOf(deviceId),
      session: (deviceId, conversationId) => store.session(deviceId, conversationId),
    };
    try {
      expect(store.listedProject('s-far')).toBe('p-far');
      expect(store.listedProject('s-off')).toBe('p-off');
      // In the directory, but in that machine's hidden home project: the list cannot place it, so neither does showSession.
      expect(store.findListedSession('s-home')).not.toBeNull();
      expect(store.listedProject('s-home')).toBeNull();
      expect(store.listedProject('s-nowhere')).toBeNull();
    } finally {
      sidebarStore.machines = before;
    }
  });
});

describe('#7199 打开云电脑上的会话:醒着也现问管家(设备表里的「醒着」可能还是睡下之前的)', () => {
  it('starts wake tracking once and checks the viewed cloud machine again only on a visible return', async () => {
    const { appState, sidebarStore } = await import('@renderer/lib/stores/app-state');
    const { machineRegistry } = await import('@renderer/lib/machine-routing');
    const nav = appState.navigation;
    const previousView = nav.currentViewId;
    const previousSession = nav.viewParamsStore.session;
    const previousMachines = sidebarStore.machines;
    const projectId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const deviceId = 'cloud-wake-start-fixture';
    const store = new RemoteHostsStore();
    const wake = vi.spyOn(store, 'wakeCloudComputer').mockResolvedValue(true);
    const revalidate = vi.spyOn(nav, 'revalidate').mockImplementation(() => {});
    const addEvent = vi.spyOn(document, 'addEventListener');
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    try {
      runInAction(() => { nav.currentViewId = 'home'; });
      store.start();
      const firstPassRevalidations = revalidate.mock.calls.length;
      expect(firstPassRevalidations).toBeGreaterThan(0);
      store.start();
      expect(revalidate).toHaveBeenCalledTimes(firstPassRevalidations);
      const registered = addEvent.mock.calls.filter(([event]) => event === 'visibilitychange');
      expect(registered).toHaveLength(1);
      const listener = registered[0]?.[1];
      if (typeof listener !== 'function') throw new Error('Expected a visibility listener');

      machineRegistry.register(deviceId, [projectId]);
      const record = device({ id: deviceId, directTerminal: false, cloudComputer: 'awake' });
      runInAction(() => {
        store.hosts.set(deviceId, { device: record, link: 'closed', synced: false });
        nav.viewParamsStore.session = { projectId, sessionId };
        nav.currentViewId = 'session';
      });
      expect(wake).toHaveBeenCalledExactlyOnceWith(deviceId);

      runInAction(() => {
        store.hosts.set(deviceId, { device: { ...record, cloudComputer: 'asleep' }, link: 'closed', synced: false });
      });
      listener(new Event('visibilitychange'));
      expect(wake).toHaveBeenCalledTimes(1);

      visibility.mockReturnValue('visible');
      listener(new Event('visibilitychange'));
      expect(wake).toHaveBeenCalledTimes(2);
      expect(wake).toHaveBeenLastCalledWith(deviceId);

      runInAction(() => {
        store.hosts.set(deviceId, { device: { ...record, cloudComputer: 'waking' }, link: 'closed', synced: false });
      });
      listener(new Event('visibilitychange'));
      expect(wake).toHaveBeenCalledTimes(2);
    } finally {
      for (const [event, listener] of addEvent.mock.calls) {
        if (event === 'visibilitychange') document.removeEventListener(event, listener);
      }
      runInAction(() => {
        nav.currentViewId = previousView;
        nav.viewParamsStore.session = previousSession;
        sidebarStore.machines = previousMachines;
        store.hosts.delete(deviceId);
      });
      machineRegistry.forgetMachine(deviceId);
      visibility.mockRestore();
      addEvent.mockRestore();
      revalidate.mockRestore();
      wake.mockRestore();
    }
  });

  it('keeps a terminal wake timeout through repeated waking snapshots until the host is awake', async () => {
    const store = new RemoteHostsStore();
    store.start();
    let devices = [device({ id: 'timed-out-cloud', isOnline: false, directTerminal: false, cloudComputer: 'waking' })];
    const listeners = new Set<() => void>();
    const off = installRemoteHostsBridge({
      listDevices: () => devices,
      subscribeDevices: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
      pickFolder: async () => null,
      wakeCloudComputer: async () => { throw { reason: 'timeout', code: null, message: 'host stayed unavailable' }; },
    });
    try {
      expect(await store.wakeCloudComputer('timed-out-cloud')).toBe(false);
      expect(store.connectionState('timed-out-cloud')).toBe('wake-failed');
      for (const listener of listeners) listener();
      expect(store.connectionState('timed-out-cloud')).toBe('wake-failed');
      expect(store.wakeFailure('timed-out-cloud')?.reason).toBe('timeout');
      devices = [device({ id: 'timed-out-cloud', cloudComputer: 'awake' })];
      for (const listener of listeners) listener();
      expect(store.wakeFailure('timed-out-cloud')).toBeNull();
    } finally { off(); }
  });

  it('管家说它醒着时那一下没成:❌ 记成「没能唤醒」(没叫过它);睡着时叫醒没成照记', async () => {
    const store = new RemoteHostsStore();
    store.start();
    let devices = [device({ id: 'cloud', isOnline: false, cloudComputer: 'awake' })];
    const listeners = new Set<() => void>();
    const wakeCloudComputer = vi.fn(async () => {
      throw new Error('cloud-computer GET /state got no answer');
    });
    const off = installRemoteHostsBridge({
      listDevices: () => devices,
      subscribeDevices: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      pickFolder: async () => null,
      wakeCloudComputer,
    } as never);
    expect(await store.wakeCloudComputer('cloud')).toBe(false);
    expect(store.wakeFailure('cloud')).toBeNull();

    devices = [device({ id: 'cloud', isOnline: false, cloudComputer: 'asleep' })];
    for (const listener of listeners) listener();
    expect(await store.wakeCloudComputer('cloud')).toBe(false);
    expect(store.wakeFailure('cloud')).not.toBeNull();
    expect(wakeCloudComputer).toHaveBeenCalledTimes(2);
    off();
  });
});

describe('SSH observations across the device list, task and notice', () => {
  const expected = {
    disconnected: 'disconnected', unmapped: 'unmapped', unreachable: 'reconnecting',
    signInRequired: 'sign-in', hostKeyChanged: 'hostKeyChanged', refused: 'refused',
    notRunning: 'notRunning', notInstalled: 'notInstalled', notSignedIn: 'notSignedIn',
    outdated: 'outdated', updating: 'updating', updateFailed: 'update-failed',
    waitingIdle: 'waitingIdle', confirmationRequired: 'confirmationRequired',
  } as const satisfies Record<SshLinkFailure, string>;

  it.each(Object.entries(expected) as Array<[SshLinkFailure, typeof expected[SshLinkFailure]]>)(
    'preserves %s with a stale protocol report and either cloud heartbeat',
    (reason, state) => {
      for (const online of [true, false]) {
        const facts = remoteLinkFacts('box', new Set(['box']), reason, online);
        expect(facts.sshLink).toBe(reason);
        const connection = machineConnectionState({
          device: device({ ...facts, notices: [{ kind: 'server-too-old' }] }), link: 'tooOld', synced: true,
        });
        expect(connection).toBe(state);
        const notice = machineNotice({ connection, deviceId: 'box', label: 'Box', dials: 2, translate: key => key,
          notices: [{ kind: 'server-too-old' }], signIn: vi.fn() });
        if (reason === 'disconnected') expect(notice).toBeNull();
        if (reason === 'hostKeyChanged') expect(notice?.title).toBe('remoteHost.ssh.hostKeyChanged');
        if (reason === 'signInRequired') expect(notice?.action?.label).toBe('remoteHost.signIn');
        expect(remoteLinkFacts('other', new Set(['box']), reason, online)).toEqual({ isOnline: online });
      }
    }
  );

  it('offers Device settings when an update failed; a blocked machine says the draft is kept only when there is one', () => {
    const base = { deviceId: 'box', label: 'Box', dials: 0, translate: (key: string) => key };
    const failed = machineNotice({ ...base, connection: 'update-failed' });
    expect(failed?.title).toBe('session.remoteDeviceUpdateFailed');
    expect(failed?.action?.label).toBe('remoteHost.ssh.settings');
    expect(machineNotice({ ...base, connection: 'updating' })?.action).toBeUndefined();
    for (const [connection, key] of [
      ['update-failed', 'session.remoteDeviceUpdateFailed'], ['updating', 'session.remoteDeviceUpdating'],
      ['offline', 'session.remoteDeviceOffline'], ['waking', 'session.remoteDeviceWaking'],
    ] as const) {
      expect(machineNotice({ ...base, connection })).toMatchObject({ title: key, description: undefined });
      expect(machineNotice({ ...base, connection, hasDraft: true })).toMatchObject({ title: key, description: 'session.remoteDeviceDraftKept' });
    }
    expect(machineNotice({ ...base, connection: 'sign-in', hasDraft: true })?.description).toBeUndefined();
  });

  it('assigns service and identity failures to the shared device notice', async () => {
    const { sshLinkNoticeReason } = await import('@/lib/sshLinkNotice');
    expect(sshLinkNoticeReason('hostKeyChanged')).toBe('hostKeyChanged');
    expect(sshLinkNoticeReason('notRunning')).toBe('notRunning');
    expect(sshLinkNoticeReason('signInRequired')).toBeNull();
    expect(sshLinkNoticeReason('disconnected')).toBeNull();
  });

  it('keeps identity verification ahead of an update heartbeat and distinguishes an unread directory', () => {
    const caps = { app_version: '1', server_update: { state: 'ready' as const, version: '2' } };
    expect(reportedSshUpdate({ status: 'online', capabilities: { terminals: [], runtimes: [], host_runtime_capability: 0, ...caps } }, 'hostKeyChanged')).toBe('hostKeyChanged');
    expect(remoteLinkFacts('box', null, null, false)).toEqual({ isOnline: false, linkUnknown: true });
  });
});
