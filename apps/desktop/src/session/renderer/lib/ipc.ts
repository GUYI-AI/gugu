import type { RpcRouter } from '@main/rpc';
import { createEventEmitter, type EmitterAdapter } from '@shared/lib/ipc/events';
import { createRPCClient } from '@shared/lib/ipc/rpc';
import type { SessionHostBridgeApi } from '@shared/lib/ipc/session-host-client';
import { findSessionHostBridge, type SessionHostBridge } from './electron-api';
import { machineClient, machineEventOn, reportMachineOutdated } from './machine-clients';
import { finishOnProtocol20Host } from './protocol-20-host';
import { collectEntityIds, machineCodec as codecOf, machineOfChannel, machineRegistry } from './machine-routing';

// @@@task-fusion (#2802) / @@@task-web-host — 桥的解析在 electron-api.ts(桌面 preload 或网页版
// WebSocket 桥)。**按调用时解析,不在模块求值时定死**:网页版里这个 bundle 可能被预热加载,那时
// 壳还没把 WebSocket 桥装上(MBP 实测:app.getAppVersion 在模块求值时就找不到桥)。
// 取不到(SSR/测试)才落到下面那组 fail-loud 桩。
const unavailable: SessionHostBridge = ({
        invoke: (channel: string) => {
          throw new Error(`electronAPI.invoke is unavailable for ${channel}`);
        },
        eventSend: (channel: string) => {
          throw new Error(`electronAPI.eventSend is unavailable for ${channel}`);
        },
        eventOn: () => () => {},
        getPathForFile: () => '',
      } as unknown as SessionHostBridge);

const electronAPI: SessionHostBridge = {
  invoke: (channel, ...args) => (findSessionHostBridge() ?? unavailable).invoke(channel, ...args),
  eventSend: (channel, data) => (findSessionHostBridge() ?? unavailable).eventSend(channel, data),
  eventOn: (channel, cb) => (findSessionHostBridge() ?? unavailable).eventOn(channel, cb),
  getPathForFile: (file) => (findSessionHostBridge() ?? unavailable).getPathForFile(file),
  requestWirePort: (channel) => (findSessionHostBridge() ?? unavailable).requestWirePort(channel),
};

// #6264 一套工作台:同一个 `rpc` / `events`,每次按它说的是哪台机器上的东西选线(machine-routing.ts)。
// 本机 = 上面那座桥;别的机器 = 它的会话页宿主客户端(machine-clients.ts)。

class MachineUnreachableError extends Error {
  constructor(deviceId: string) {
    super(`[machine] cannot reach the task page host of ${deviceId} (no bridge installed)`);
    this.name = 'MachineUnreachableError';
  }
}

/**
 * 那台机器的咕咕还没有这个方法(它比这边旧):它的路由表原样说「No handler registered for '<方法>'」。换成一个带
 * `server_outdated`(machine-clients.ts 认的同一个码)的错,界面据此说「那台咕咕需要更新」,❌ 把原话当成功能坏了。
 */
class MachineOutdatedError extends Error {
  readonly code = 'server_outdated';
  constructor(readonly deviceId: string, readonly channel: string) {
    super(`[machine] ${deviceId} runs an older 咕咕 without ${channel}: update it`);
    this.name = 'MachineOutdatedError';
  }
}

function remoteApi(deviceId: string): SessionHostBridgeApi {
  const client = machineClient(deviceId);
  if (!client) throw new MachineUnreachableError(deviceId);
  return client.api;
}

/** An event of that machine, followed onto each new client of it (`machineEventOn`). */
function machineEventOnOrThrow(deviceId: string, channel: string, cb: (data: unknown) => void): () => void {
  const off = machineEventOn(deviceId, channel, cb);
  if (!off) throw new MachineUnreachableError(deviceId);
  return off;
}

/** 从那台机器收进来的一份数据:固定 id 换成这边的别名,里面的实体 id 记到它名下。 */
function receiveFrom(deviceId: string, value: unknown): unknown {
  const local = codecOf(deviceId).inbound(value);
  machineRegistry.absorb(deviceId, local);
  return local;
}

declare const __APP_VERSION__: string | undefined;

/** 那台机器开线时报的版本就是这台的版本(同一份构建)。 */
function sameVersionAs(deviceId: string): boolean {
  const theirs = machineClient(deviceId)?.hello()?.appVersion;
  return !!theirs && typeof __APP_VERSION__ === 'string' && theirs === __APP_VERSION__;
}

async function invokeOn(deviceId: string, channel: string, args: unknown[]): Promise<unknown> {
  // 发过去的参数里新出现的实体 id(新建的任务 / 会话)记到那台机器名下,从此认得出;已有主的不改 —— 参数是这边说的,
  // 不是那台答的(propose)。拿回来的结果是那台答的,记到它名下(receiveFrom)。
  const sent: string[] = [];
  collectEntityIds(args, sent);
  machineRegistry.propose(deviceId, sent);
  const result = await remoteApi(deviceId)
    .invoke(channel, ...codecOf(deviceId).outbound(args))
    .catch((error: unknown) => {
      // 同一个版本的咕咕答「没有这个方法」不是版本差:原样报出原话,❌ 标成太旧、请那台换版本。
      if (error instanceof Error && error.message.includes(`No handler registered for '${channel}'`) && !sameVersionAs(deviceId)) {
        reportMachineOutdated(deviceId);
        throw new MachineOutdatedError(deviceId, channel);
      }
      throw error;
    });
  await finishOnProtocol20Host(deviceId, rpcOn(deviceId), channel, args, result);
  return receiveFrom(deviceId, result);
}

// 一次调用的失败(含选线失败:参数指向两台机器)是这次调用的 rejection,❌ 在调用点同步抛出 —— 调用点照 Promise 接,
// 同步抛出会穿过 `void rpc.x()`、穿出 React 的 effect 清理,把整页带进错误边界。成功的调用原样返回那个 Promise(❌ 包一层 async:
// 多出的微任务会改变调用点之间的先后)。
export const rpc = createRPCClient<RpcRouter>((channel, ...args) => {
  try {
    const deviceId = machineRegistry.route(channel, args);
    return deviceId ? invokeOn(deviceId, channel, args) : electronAPI.invoke(channel, ...args);
  } catch (error) {
    return Promise.reject(error);
  }
});

/**
 * 不在路由表里的那几条宿主通道(平台模型目录、会话重载、壳的身份口)按机器调:null = 本机。
 * 那台机器由它的主进程应答(与本机同一个 handler,见 device-session-host.ts 的兜底)。
 */
export function invokeOnMachine(machine: string | null, channel: string, ...args: unknown[]): Promise<unknown> {
  return machine ? invokeOn(machine, channel, args) : electronAPI.invoke(channel, ...args);
}

const localRpc = createRPCClient<RpcRouter>((channel, ...args) => electronAPI.invoke(channel, ...args));

/**
 * 机器级的调用(那台机器的设置、资源库、模型目录……):调用点指明机器。null / 'local' = 本机 —— 真的是本机:
 * 参数里出现别的机器上的 id 也不改道(挂父会话:child 在本机、父会话在别的机器上,这一步只能在 child 这台做)。
 */
/** Machines this app reaches by another pipe than its own machine clients (the phone shell's): set once, every reader follows. */
const routed = new Map<string, typeof rpc>();

/** Reach `machine` through `client` from now on (a transport boundary: readers keep calling `rpcOn`). */
export function routeMachine(machine: string, client: typeof rpc): void {
  routed.set(machine, client);
}

export function rpcOn(machine: string | null | undefined): typeof rpc {
  if (!machine || machine === 'local') return localRpc;
  return routed.get(machine) ?? createRPCClient<RpcRouter>((channel, ...args) => invokeOn(machine, channel, args));
}

function channelOf(eventName: string, topic?: string): string {
  return topic ? `${eventName}.${topic}` : eventName;
}

function createRendererAdapter(): EmitterAdapter {
  return {
    emit: (eventName: string, data: unknown, topic?: string) => {
      const channel = channelOf(eventName, topic);
      const deviceId = topic ? machineRegistry.machineOf(topic) : machineRegistry.route(eventName, [data]);
      if (deviceId) {
        const codec = codecOf(deviceId);
        remoteApi(deviceId).eventSend(codec.outboundChannel(channel), codec.outbound(data));
      } else electronAPI.eventSend(channel, data);
    },
    on: (eventName: string, cb: (data: unknown) => void, topic?: string) => {
      // 事件总线只给拼好的频道(`<事件>.<topic>`),topic 参数通常是空的:按频道认机器。
      const channel = channelOf(eventName, topic);
      const deviceId = machineOfChannel(machineRegistry, channel);
      if (deviceId) return machineEventOnOrThrow(deviceId, codecOf(deviceId).outboundChannel(channel), (data) => cb(receiveFrom(deviceId, data)));
      return electronAPI.eventOn(channel, cb);
    },
  };
}

export const events = createEventEmitter(createRendererAdapter());

/**
 * 在某一台机器上订一种不带 topic 的事件(null = 本机)。事件跟请求走同一条线:订阅方知道自己说的是哪台机器上的东西
 * (项目、会话、资源库切到的那台),就只在那台机器上订。❌ 不带机器的 `events.on` 去听别的机器 —— 那只听本机。
 */
export function onMachineEvent<T>(
  machine: string | null,
  event: { name: string; _data?: T },
  cb: (data: T) => void
): () => void {
  if (!machine) return events.on(event as never, cb);
  return machineEventOnOrThrow(machine, codecOf(machine).outboundChannel(event.name), (data) => cb(receiveFrom(machine, data) as T));
}
