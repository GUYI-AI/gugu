// #6264 每台别的机器一个会话页宿主客户端(帧走那台机器的设备连接:远程 SSH → SSH,远程隧道 → 咕咕云)。
// 线由咕咕壳经 remote-hosts 桥给(`openSessionHost`);客户端本身与本机网页形态同一份(session-host-client.ts)。
//
// 成本:连着的每台机器,这边每 5 s 一拍心跳(兼探活,见 MACHINE_LINK_HEARTBEAT_MS)、那边每 20 s 一拍;
// 断了按 1s→60s 退避重连,那台机器重新上线 / 刚登上时当场重连。
import { findRemoteHostsBridge, remoteHostReachable, type InstalledRemoteHostsBridge } from '@shared/remote-hosts';
import { onLocalHostLinkChange } from './electron-api';
import {
  createSessionHostClient,
  type SessionHostClient,
  type SessionHostConnectionState,
  type SessionHostPipeOpener,
} from '@shared/lib/ipc/session-host-client';
import { HOST_WS_PROTOCOL_VERSION } from '@shared/lib/ipc/host-ws-protocol';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { log } from '@renderer/utils/logger';
import { reconnectingTransport, type WireTransport } from '@gugu/session-wire';
import { machineCodec, machineRegistry } from './machine-routing';

/** 计划内换线(`switching`)对外照「通着」说:侧栏那颗点、文件树、审阅都 ❌ 因为它掉线(见 machineLinkState)。 */
export type MachineLinkState = Exclude<SessionHostConnectionState, 'switching'> | 'tooOld' | 'unavailable';

type Entry = {
  client: SessionHostClient;
  tooOld: boolean;
  versionMatchOwner: symbol | null;
};

/**
 * 这边对每台机器的心跳拍子(#156)。心跳的应答就是探活(remoteSessionHost 的 HEARTBEAT_REPLY_TIMEOUT_MS):
 * 那台机器死掉之后,下一拍(≤5 s)+ 等应答(≤8 s)就发现,机器的状态当场变成「重新连接」。
 * ❌ 用宿主的半拍(10 s)加办事的应答期限:实测 32 s 才发现,中间那半分钟它还读成「已连接」,问它的东西全挂着。
 * 只改这一边:每台机器收下一批就当场回,老版本的也一样。代价是咕咕云上每台连着的机器每分钟多十来条消息。
 */
const MACHINE_LINK_HEARTBEAT_MS = 5_000;

// A device may replace its host connection within one login. A different login
// owns a different pool, including runtime clients whose wires retry independently.
type MachinePool = {
  entries: Map<string, Entry>;
  runtimes: Map<string, unknown>;
  closeWires: Set<() => void>;
};
const pools = new WeakMap<InstalledRemoteHostsBridge, MachinePool>();

function poolOf(bridge: InstalledRemoteHostsBridge): MachinePool {
  const existing = pools.get(bridge);
  if (existing) return existing;
  const pool: MachinePool = { entries: new Map(), runtimes: new Map(), closeWires: new Set() };
  pools.set(bridge, pool);
  bridge.lifetime.addEventListener('abort', () => {
    // Cancel retries before disconnecting the underlying host can schedule more.
    pool.runtimes.clear();
    for (const close of pool.closeWires) close();
    for (const id of pool.entries.keys()) dropClient(pool, id);
    pools.delete(bridge);
  }, { once: true });
  return pool;
}

function activePool(): MachinePool | undefined {
  const bridge = findRemoteHostsBridge();
  return bridge ? pools.get(bridge) : undefined;
}
const createdListeners = new Set<(deviceId: string) => void>();

/**
 * @@@machine-subscriptions - what is subscribed on a machine belongs to the machine, not to one client of it. A machine the
 * desktop forgot and took back (`closeMachineClient`, then a new client) answers on the new client: its link listeners and
 * its event subscriptions move to it, and the new client opening is a reconnect to them (`onMachineReconnected`).
 */
const linkListeners = new Map<string, Set<() => void>>();
type EventSubscription = { channel: string; cb: (data: unknown) => void; off: (() => void) | null };
const eventSubscriptions = new Map<string, Set<EventSubscription>>();

function notify(deviceId: string): void {
  for (const listener of [...(linkListeners.get(deviceId) ?? [])]) listener();
}

/** 那台机器的客户端(懒建;桥还没装 = 拿不到,调用方按「连不上」处理)。 */
export function machineClient(deviceId: string): SessionHostClient | null {
  const bridge = findRemoteHostsBridge();
  if (!bridge?.openSessionHost || bridge.lifetime.aborted) return null;
  const pool = poolOf(bridge);
  const existing = pool.entries.get(deviceId);
  if (existing) return existing.client;
  // 那台机器此刻够不着就不开线(当场以 unreachable 失败,❌ 发一次没人应答的报到;客户端停在 closed、不退避)。
  // 回来的那一刻由 remote-hosts-store 的 reconcile 叫 reconnectMachine 当场重开。
  const opener = bridge.openSessionHost(deviceId);
  const openWhenReachable: SessionHostPipeOpener = Object.assign(
    (handlers: Parameters<SessionHostPipeOpener>[0]) => {
      const device = bridge.listDevices().find((d) => d.id === deviceId);
      return device && remoteHostReachable(device) ? opener(handlers) : Promise.reject(Object.assign(new Error(`${deviceId} is not reachable now`), { code: 'unreachable' }));
    },
    { watchPeerRestart: opener.watchPeerRestart }
  );
  const entry: Entry = {
    tooOld: false,
    versionMatchOwner: null,
    client: createSessionHostClient(openWhenReachable, {
      isReachable: () => {
        const device = bridge.listDevices().find((d) => d.id === deviceId);
        return !!device && remoteHostReachable(device);
      },
      subscribeReachability: (listener) => bridge.subscribeDevices(listener),
      peerVersion: () => bridge.listDevices().find(device => device.id === deviceId)?.version ?? null,
      subscribeEvents: true,
      heartbeatMs: MACHINE_LINK_HEARTBEAT_MS,
      retryMaxMs: 60_000,
      // 连不上 / 断了时调用方拿到的那句话(界面可能原样摆出来):说哪台机器此刻连不上,❌ 英文的传输层原文。
      messages: () => {
        const device = machineLabel(deviceId);
        const text = translateSessionMessage('deviceScope.unreachable', { device });
        return {
          hostNotConnected: text,
          hostConnectionLost: text,
          hostUnreachable: text,
          hostTooOld: translateSessionMessage('deviceScope.serverTooOld', { device }),
          clientTooOld: translateSessionMessage('deviceScope.thisTooOld', { device }),
        };
      },
      warn: (message, detail) => log.warn(`[machine:${deviceId.slice(0, 8)}] ${message}`, detail),
      onOpenFailed: (error) => {
        entry.versionMatchOwner = null;
        const tooOld = (error as { code?: unknown } | null)?.code === 'server_outdated';
        if (tooOld !== entry.tooOld) {
          entry.tooOld = tooOld;
          notify(deviceId);
        }
      },
    }),
  };
  entry.client.onStateChange(() => {
    // A new transport state owns its version observation; an old match cannot release it.
    entry.versionMatchOwner = null;
    const hello = entry.client.hello();
    if (entry.client.state() === 'open') entry.tooOld = !!hello && hello.protocol < HOST_WS_PROTOCOL_VERSION;
    notify(deviceId);
  });
  pool.entries.set(deviceId, entry);
  for (const subscription of eventSubscriptions.get(deviceId) ?? []) subscription.off = entry.client.api.eventOn(subscription.channel, subscription.cb);
  for (const listener of [...createdListeners]) listener(deviceId);
  return entry.client;
}

/**
 * Subscribe to an event of that machine, on its client of the moment and on every later one (@@@machine-subscriptions);
 * null while that machine has no bridge (it cannot be reached).
 */
export function machineEventOn(deviceId: string, channel: string, cb: (data: unknown) => void): (() => void) | null {
  const client = machineClient(deviceId);
  if (!client) return null;
  const subscription: EventSubscription = { channel, cb, off: client.api.eventOn(channel, cb) };
  const subscriptions = eventSubscriptions.get(deviceId) ?? eventSubscriptions.set(deviceId, new Set()).get(deviceId)!;
  subscriptions.add(subscription);
  return () => {
    subscription.off?.();
    subscription.off = null;
    subscriptions.delete(subscription);
    if (!subscriptions.size && eventSubscriptions.get(deviceId) === subscriptions) eventSubscriptions.delete(deviceId);
  };
}

/**
 * 每台连着的机器(此刻的与以后连上的)各跑一次 setup,返回全部退订。给真要听**每台**机器的那几种低频事件用
 * (项目清单变了、项目分组、App 程序通知、会话开户改名);项目里的事件按项目所在的机器订(onMachineEvent)。
 * A machine runs its setup once, not once per client: what the setup subscribed follows the machine to its next client
 * (@@@machine-subscriptions).
 */
export function onEachMachine(setup: (deviceId: string) => () => void): () => void {
  const offs = new Map<string, () => void>();
  const listener = (deviceId: string) => {
    if (!offs.has(deviceId)) offs.set(deviceId, setup(deviceId));
  };
  for (const deviceId of activePool()?.entries.keys() ?? []) listener(deviceId);
  createdListeners.add(listener);
  return () => {
    createdListeners.delete(listener);
    for (const off of offs.values()) off();
  };
}

/** 那台机器给人看的名字(设备行上的那个);桥还没装、清单里没有它 = 设备 id。 */
export function machineLabel(deviceId: string): string {
  return findRemoteHostsBridge()?.listDevices().find((d) => d.id === deviceId)?.label ?? deviceId;
}

/**
 * 开机时到那台机器的频道从咕咕云换到设备连接(隧道通了):旧窗口关、新窗口当场开,这一段照「通着」说
 * (2026-10-27 owner:「每次打开都闪一下」—— 侧栏的点掉成重连、文件树变「无响应」,网络其实一直好好的)。
 * 新窗口开不成,客户端才落到 closed,那时才是断了。
 */
export function machineLinkState(deviceId: string): MachineLinkState {
  const entry = activePool()?.entries.get(deviceId);
  if (!entry) return findRemoteHostsBridge()?.openSessionHost ? 'closed' : 'unavailable';
  if (entry.tooOld) return 'tooOld';
  const state = entry.client.state();
  return state === 'switching' ? 'open' : state;
}

/**
 * 已连上的对端答某个 RPC「没有 handler」同样是明确的版本不匹配。先把整台机器标成太旧、请宿主桥匹配版本，
 * ❌ 让具体功能把它误报成引擎故障。对端换版重启会关掉当前窗口；常规重连随后重试等待机器链路的工作。
 */
export function reportMachineOutdated(deviceId: string): void {
  const entry = activePool()?.entries.get(deviceId);
  // 同一批挂载的页面可能一起撞见这个缺口；第一份观察负责唯一一次换版请求，其余页面读共享的机器状态。
  if (!entry || entry.tooOld) return;
  const owner = Symbol('version-match');
  entry.versionMatchOwner = owner;
  entry.tooOld = true;
  notify(deviceId);
  // 换版请求失败(没有桥 / 匹配说「不是旧版」/ 请求被拒)时必须把锁放掉:连接稳着的时候
  // `onMachineReconnected` 永远不来,锁死 = 这条路径再也不问、界面也不恢复(评审 P2)。
  // 放掉之后沿用既有的失败-重试节奏:下一次真实失败会再走一遍这里。
  const releaseLock = (): void => {
    if (activePool()?.entries.get(deviceId) !== entry || entry.versionMatchOwner !== owner) return;
    entry.versionMatchOwner = null;
    if (entry.tooOld) {
      entry.tooOld = false;
      notify(deviceId);
    }
  };
  const match = findRemoteHostsBridge()?.matchServerVersion;
  if (!match) {
    releaseLock();
    return;
  }
  void match(deviceId).then((matched) => {
    // true = 换版已排上:等对端重启,由既有的重连 + hello 判版本把锁解开。
    if (!matched) releaseLock();
  }).catch((error: unknown) => {
    log.warn(`[machine:${deviceId.slice(0, 8)}] version match request failed`, { error: String(error) });
    releaseLock();
  });
}

/** 正在换线(旧窗口已关、新窗口在开):这时失败的问是旧窗口上的,等新窗口开好就能重来。 */
export function machineLinkHandingOff(deviceId: string): boolean {
  return activePool()?.entries.get(deviceId)?.client.state() === 'switching';
}

export function subscribeMachineLink(deviceId: string, listener: () => void): () => void {
  machineClient(deviceId);
  const listeners = linkListeners.get(deviceId) ?? linkListeners.set(deviceId, new Set()).get(deviceId)!;
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size && linkListeners.get(deviceId) === listeners) linkListeners.delete(deviceId);
  };
}

/** That machine's link across its clients (@@@machine-subscriptions): its current client's state, closed with none. */
export function machineLink(deviceId: string): { state(): SessionHostConnectionState; onStateChange(cb: (state: SessionHostConnectionState) => void): () => void } {
  const state = () => activePool()?.entries.get(deviceId)?.client.state() ?? 'closed';
  return { state, onStateChange: (cb) => subscribeMachineLink(deviceId, () => cb(state())) };
}

/**
 * 到那台机器宿主的线从断变通的那一下(重连上了;订上时已经通着的不算)。null = 本机:账号进程重启过,
 * 接上的是另一个进程(onLocalHostLinkChange)。两种情形一样:这一页在那边订的、起的、问过的都可能没了,
 * 由订的人在这一下重来,不分本机别的机器。换线换好了也算:新窗口上的订阅要重订、旧窗口上落空的问要重来,
 * 虽然对外一直说「通着」。
 */
export function onMachineReconnected(deviceId: string | null, cb: () => void): () => void {
  if (deviceId === null) return onLocalHostLinkChange((open) => { if (open) cb(); });
  // 「真的重连了」= 客户端这一层的连通从断到通。tooOld 的置位/放锁只是「这次问不通、还能再试」,
  // ❌ 借用这一下当重连(评审):连续失败会连着触发假重连,等待中的页面白白重开一遍。
  const windowOpen = () => activePool()?.entries.get(deviceId)?.client.state() === 'open';
  let open = windowOpen();
  return subscribeMachineLink(deviceId, () => {
    const now = windowOpen();
    if (now && !open) cb();
    open = now;
  });
}

/** 那台机器刚上线 / 刚登上:别等退避。 */
export function reconnectMachine(deviceId: string, options?: { automatic?: boolean }): void {
  activePool()?.entries.get(deviceId)?.client.reconnectNow(options);
}

/** A device left the roster. Its login can still reconnect if the device returns. */
export function closeMachineClient(deviceId: string): void {
  const pool = activePool();
  if (pool) dropClient(pool, deviceId);
}

function dropClient(pool: MachinePool, deviceId: string): void {
  const entry = pool.entries.get(deviceId);
  if (!entry) return;
  pool.entries.delete(deviceId);
  for (const subscription of eventSubscriptions.get(deviceId) ?? []) {
    subscription.off?.();
    subscription.off = null;
  }
  entry.client.close();
  notify(deviceId);
}

/**
 * 那台机器上某个 wire(ACP / agent-config 运行时)的传输:断了自己重开、重挂订阅;
 * 进出的消息过一遍机器边界的换名(与 rpc 同一个,见 machine-routing.ts 末尾)。
 */
type MachineWire = WireTransport & { lifetime: AbortSignal };

function requireBridge(): InstalledRemoteHostsBridge {
  const bridge = findRemoteHostsBridge();
  if (!bridge?.openSessionHost || bridge.lifetime.aborted) throw new Error('Remote host bridge is unavailable');
  return bridge;
}

export function machineRuntime<T>(deviceId: string, channel: string, create: (wire: MachineWire) => T): T {
  const pool = poolOf(requireBridge());
  const key = channel + '/' + deviceId;
  if (pool.runtimes.has(key)) return pool.runtimes.get(key) as T;
  const wire = machineWireTransport(deviceId, channel);
  try {
    const runtime = create(wire);
    pool.runtimes.set(key, runtime);
    return runtime;
  } catch (error) {
    wire.close?.();
    throw error;
  }
}

export function machineWireTransport(deviceId: string, channel: string): MachineWire {
  const bridge = requireBridge();
  const pool = poolOf(bridge);
  const lifetime = new AbortController();
  const reach = () => {
    if (lifetime.signal.aborted || bridge !== findRemoteHostsBridge()) throw new Error('Remote host bridge changed');
    const host = machineClient(deviceId);
    if (!host) throw new Error(`[machine] cannot reach the task page host of ${deviceId.slice(0, 8)}`);
    return host;
  };
  reach();
  const codec = machineCodec(deviceId);
  // Each opening on that machine's client of the moment (@@@machine-subscriptions), not the one this transport began on.
  const inner = reconnectingTransport(() => reach().openWireTransport(channel));
  const close = () => {
    if (!pool.closeWires.delete(close)) return;
    inner.close();
    lifetime.abort();
  };
  pool.closeWires.add(close);
  return {
    lifetime: lifetime.signal,
    post: (message) => inner.post(codec.outbound(message)),
    onMessage: (cb) =>
      inner.onMessage((message) => {
        const local = codec.inbound(message);
        machineRegistry.absorb(deviceId, local);
        cb(local);
      }),
    onDisconnect: (cb) => {
      const off = inner.onDisconnect(cb);
      lifetime.signal.addEventListener('abort', cb, { once: true });
      return () => { off(); lifetime.signal.removeEventListener('abort', cb); };
    },
    onReconnect: (cb) => inner.onReconnect(cb),
    close,
  };
}
