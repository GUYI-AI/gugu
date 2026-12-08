// RemoteHostsStore 的纯函数(只读参数,❌ 读 store 实例或模块里会变的状态):机器的键、到那台机器的线与侧栏那颗点、
// 名册行与会话目录行的形状。store 照旧在原处调用,调用顺序不变;这个文件 ❌ import remote-hosts-store.ts。
import { normalizeAgentType } from '@gugu/core/agentTypes';
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract';
import type { SessionHostClient } from '@shared/lib/ipc/session-host-client';
import type { MachineLinkState } from '@renderer/lib/machine-clients';
import type { Identity, Profile } from '@/lib/displayIdentity';
import { pickableWorkDevices, remoteHostReachable, type CloudComputerWakeFailure, type RemoteHostDevice } from '@/session/shared/remote-hosts';
import { serverUpdateStaleMs } from '@gugu/core/cloud/serverMachineHealth';
import type { DeviceServerUpdate } from '@gugu/core/shared/types/deviceHost';
import { hostConnectionState, type HostConnectionState } from './connection-status';

const REMOTE_PREFIX = 'remote:';

/** 缓存 / 机器选择器里区分机器的键:`remote:<deviceId>`。 */
export function remoteSessionKey(deviceId: string): string {
  return `${REMOTE_PREFIX}${deviceId}`;
}

export function isRemoteKey(key: string | null | undefined): boolean {
  return typeof key === 'string' && key.startsWith(REMOTE_PREFIX);
}

/** `remote:<deviceId>` → deviceId。 */
export function deviceIdFromRemoteKey(key: string): string | null {
  if (!isRemoteKey(key)) return null;
  const rest = key.slice(REMOTE_PREFIX.length);
  const colon = rest.indexOf(':');
  return colon === -1 ? rest : rest.slice(0, colon);
}

export type RemoteHostState = {
  device: RemoteHostDevice;
  /** 到那台机器会话页宿主的线此刻怎样(tooOld = 那台机器上的咕咕 server 太旧)。 */
  link: MachineLinkState;
  /** 连上过、拿到过它的项目清单。 */
  synced: boolean;
  lastSessionListAt?: number;
};

/**
 * 名册行上的 engine 是 agent 类型(`claude-code`),目录行上是 harness id(`claude`):按开户时同一个换法换过去,
 * 图标才对得上。这台桌面还不认得的 harness(那台机器更新)原样留着 —— 只是取不到图标、显示首字母,❌ 让整个 @ 落空。
 */
export function engineOf(harness: string): string {
  try {
    return normalizeAgentType(harness);
  } catch {
    return harness;
  }
}

/** #7199 这一端叫醒云电脑这件事走到哪了:在叫 / 没叫醒(带原因)。叫醒了就不再记。 */
export type CloudWake = { status: 'waking' } | { status: 'failed'; failure: CloudComputerWakeFailure };

/** 叫醒那台云电脑没成的原因(RemoteHostsStore.wakeFailure):没在叫 / 叫醒了 = null。 */
export function wakeFailureOf(wake: CloudWake | undefined): CloudComputerWakeFailure | null {
  return wake?.status === 'failed' ? wake.failure : null;
}

/** 人能选来开任务或挂文件夹的机器(RemoteHostsStore.pickableMachineIds):每台只列一个版本,不列本机和个人助理宿主。 */
export function pickableMachineIdsOf(hosts: Iterable<Pick<RemoteHostState, 'device'>>, locale: string): string[] {
  return pickableWorkDevices(Array.from(hosts, ({ device }) => device), locale).map(device => device.id);
}

/** 有一台机器还没连上读过它的项目清单(RemoteHostsStore.awaitsMachineLists 的最后一问)。 */
export function machineListMissing(hosts: Iterable<Pick<RemoteHostState, 'synced'>>): boolean {
  return [...hosts].some((state) => !state.synced);
}

/** 会话目录里一条有咕咕身份的会话 → 名册(session_peers)那一行(RemoteHostsStore.directoryPeers)。 */
export function directoryPeerOf(session: SessionpageSessionSummary, id: string, identity: Identity, profile?: Profile) {
  return {
    sessionId: session.conversationId,
    title: session.title,
    identity: { users: { id, display_name: identity.display_name, gugu_number: identity.gugu_number,
      ...(profile?.session_archived_at != null ? { session_archived_at: profile.session_archived_at } : {}) } },
    engine: engineOf(session.harness),
    last_active_at: session.lastInteractedAt,
  };
}

/** 在那台机器上把文件夹加成项目时的项目名(RemoteHostsStore.ensureProject):路径最后一段,没有就是整条路径。 */
export function projectNameOf(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() || path;
}

/** 那台机器刚从离线回来(RemoteHostsStore.reconcile):上一份读数够不着它、这一份够得着。 */
export function cameBackOnline(current: Pick<RemoteHostState, 'device'> | undefined, device: RemoteHostDevice): boolean {
  return current !== undefined && !remoteHostReachable(current.device) && remoteHostReachable(device);
}

/** 主目录表去掉这台机器的那一格(RemoteHostsStore.forget)。 */
export function homeDirsWithout(homeDirs: Record<string, string>, deviceId: string): Record<string, string> {
  const { [deviceId]: _home, ...rest } = homeDirs;
  return rest;
}

/**
 * 心跳说那台机器在时,到它的线要不要现在重开(纯函数,单测钉):断着的要;开着、但 hello 说对面太旧,而设备行
 * 报的版本已经不是 hello 时那一版的,也要 —— 咕咕 server 换版时旧线什么也不说就死了,要等下一拍心跳(20 s)
 * 才知道;设备行在新版起来后第一拍心跳就换了版本。版本没变(一直不升级的旧机器)或有一边不报版本,照旧不动。
 * 刚从离线回来的(`cameBack`):正在开的那一次是离线时发出去的,对面没人接,要等满超时 —— 作废它,立刻重开。
 */
export function linkNeedsReopen(
  device: Pick<RemoteHostDevice, 'version' | 'notices'>,
  link: MachineLinkState,
  client: Pick<SessionHostClient, 'state' | 'hello'>,
  cameBack = false
): boolean {
  if (device.notices?.some(notice => notice.kind === 'desktop-too-old')) return false;
  if (client.state() === 'closed') return true;
  if (client.state() === 'connecting') return cameBack;
  const helloVersion = client.hello()?.appVersion;
  return link === 'tooOld' && client.state() === 'open' && !!device.version && !!helloVersion && device.version !== helloVersion;
}

/**
 * 这一轮重连拨了几次(纯函数,单测钉):每次从「没在拨」进到「在拨」算一次,连通了清零。
 * 同一次拨里线状态的重复通知(connecting → connecting)不算。那台机器读成离线时线照样隔一会儿拨一次,那不算
 * 这一轮的 —— ❌ 机器回来那一下亮出「第 125 次尝试」(owner 试用实例实测)。
 */
export function dialsAfter(dials: number, previous: MachineLinkState | null, link: MachineLinkState, reachable = true): number {
  if (link === 'open' || !reachable) return 0;
  return link === 'connecting' && previous !== 'connecting' ? dials + 1 : dials;
}

/** 侧栏那颗点的判据(纯函数,单测钉):设备状况 + 到它会话页宿主的线。 */
export function machineConnectionState(
  state: Pick<RemoteHostState, 'device' | 'link' | 'synced'>,
  /** #7199 这一端正在叫醒它 / 叫醒没成(只对云电脑有)。 */
  wake: CloudWake['status'] | null,
  /** Server clock (`serverNow()`): `lastSeenAt` is stamped by the backend. */
  nowMs: number
): HostConnectionState {
  // 远程 SSH 的机器太旧:设备连接那一格说得更具体(正在替它升级 / 没升成),先看它。
  const ssh = state.device.sshLink;
  const desktopTooOld = state.device.notices?.some(notice => notice.kind === 'desktop-too-old');
  const versionMismatch = desktopTooOld || state.device.notices?.some(notice => notice.kind === 'server-too-old');
  // Any other machine updates itself and says so in its heartbeat: the same states as an SSH machine.
  // Its update cannot fix a desktop that is the older side.
  const update = ssh || desktopTooOld ? undefined : reportedServerUpdate(state.device, nowMs);
  if ((state.link === 'tooOld' || versionMismatch) && !ssh) {
    return update === 'downloading' || update === 'switching' ? 'updating' : update === 'failed' ? 'update-failed' : 'outdated';
  }
  // Switching packages drops its line and its row reads offline until the new version is up: updating, ❌ "offline".
  if (update === 'switching' && state.link !== 'open') return 'updating';
  // 线没通就是在连:不管这一刻是在拨(connecting)还是在等下一次退避(closed)。只看 closed 的话,连上过的机器断了之后,
  // 每一次重连在飞的那几秒会读成「已连接」,再一失败又翻回「重连中」,直到心跳租约过期才停(#137)。
  const attempting = state.link === 'connecting' || state.link === 'closed';
  return hostConnectionState({
    online: state.device.isOnline,
    loading: attempting && !state.synced,
    unreachable: state.device.isOnline && attempting && state.synced,
    sshLink: state.device.sshLink ?? null,
    cloudComputer: state.device.cloudComputer ?? null,
    wake: state.device.cloudComputer ? wake : null,
    linkUnknown: state.device.linkUnknown === true,
  });
}

/**
 * The update a machine's heartbeat reports, while that report is still true. A machine that is online keeps writing
 * it (and drops a stale one itself); one that went offline last said it at `lastSeenAt`, so the report lasts as long
 * as the server would keep it (`serverUpdateStaleMs`) from that heartbeat. A machine that died mid-update then reads
 * offline, ❌ "updating" forever.
 */
function reportedServerUpdate(device: RemoteHostDevice, nowMs: number): DeviceServerUpdate['state'] | undefined {
  const update = device.serverUpdate?.state;
  if (!update || update === 'idle') return undefined;
  if (device.isOnline || !device.lastSeenAt) return update;
  return nowMs - Date.parse(device.lastSeenAt) <= serverUpdateStaleMs(update) ? update : undefined;
}
