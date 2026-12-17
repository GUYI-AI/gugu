// #6264 一套工作台的缝:每次 `rpc.*` 调用 / 事件订阅,按它说的是哪台机器上的东西选线
// (behavior gugu-server.md 第 8 条:别的机器上的会话与本机同一套界面与能力,只差请求走本机还是走到那台机器)。
//
// 机器是实体的属性(照 Zed:项目属于一台机器,❌ 整页有一个「当前机器」)。所以不靠调用点声明,而是认参数里的实体 id:
//   · 项目 / 任务 / 会话 / 工作区 / 终端的 id —— 远端机器的项目清单、它的应答与推送里出现过的,都记在这里;
//   · pty 会话 id(`<projectId>:<scope>:<leaf>`)按前缀的项目认。
// 认不出的一律本机:本机库里没有那台机器的 uuid,错走本机只会当场「找不到」,❌ 悄悄改错东西。
// 本机专属的命名空间(窗口、内置浏览器、界面布局记忆、SSH 直连 / 端口转发)永不外发;
// 机器级的调用(那台机器的设置、资源库、模型目录……)由调用点经 `rpcOn(machine)` 指明。

import { action, makeObservable, observable } from 'mobx';
import { IMPLICIT_SESSION_HOME_PROJECT_ID } from '@shared/core/projects/session-home-project';

/** 一次调用里认出的机器:null = 本机。 */
type RoutedMachine = string | null;

/** 一份清单是谁说的:那台机器自己答的(定主,register),还是账号上记着的那份(只给没主的定主,propose)。 */
export type MachineListSource = 'machine' | 'account';

class MachineRoutingConflictError extends Error {
  constructor(channel: string, machines: readonly string[]) {
    super(`[machine-routing] the arguments of ${channel} point at several machines: ${machines.join(', ')}`);
    this.name = 'MachineRoutingConflictError';
  }
}

/** 这些命名空间属于看界面的这台电脑,永不外发(宿主那一侧也挡着,见 device-session-host.ts)。 */
const LOCAL_ONLY_NAMESPACES = new Set([
  'app',
  'browser',
  'remotePorts',
  'viewState',
  'extensions',
  'resourceMonitor',
]);

/**
 * 带着项目 / 会话 id、却属于这台电脑的几条:
 *  · `gugu-preview://` 的登记表在看界面的这台电脑的主进程里(别的机器上的页面由这台电脑按块取来渲染,见 preview-protocol.ts);
 *  · 别的机器上一份文件的流式读(`readStreamed`):这台电脑的主进程经那台机器的设备连接取,工作区按那台机器的叫法给;
 *  · 屏上有哪些会话,报给这台电脑自己的闲置回收(app/sessions-on-screen.ts)—— 屏上摆着别的机器上的会话也一样。
 */
const LOCAL_ONLY_CHANNELS = new Set([
  'workspace.files.createDocumentPreview',
  'workspace.files.createChatFolderPreview',
  'workspace.files.createRemotePreview',
  'workspace.files.setPreviewDocument',
  'workspace.files.previewAssetsChanged',
  'workspace.files.releasePreview',
  'workspace.files.readStreamed',
  'workspace.files.streamsFrom',
  'sessions.reportSessionsOnScreen',
]);

/** A channel the computer showing the page answers itself, whichever machine holds the sessions. */
export function windowOnlyChannel(channel: string): boolean {
  return LOCAL_ONLY_NAMESPACES.has(channel.split('.', 1)[0] ?? '') || LOCAL_ONLY_CHANNELS.has(channel);
}

/** 值是实体 id 的键(会话页宿主自己的实体;❌ 咕咕云身份那类跨机器的 id,那会把本机调用错发出去)。 */
const ENTITY_KEYS = new Set(['projectId', 'sessionId', 'workspaceId', 'terminalId']);
/** 带了这些键的对象,它自己的 `id` 也是那台机器上的实体(会话、终端)。 */
const OWNER_KEYS = ['projectId', 'sessionId'];

const MAX_WALK_NODES = 5_000;
const MAX_WALK_DEPTH = 6;

function looksLikeEntityId(value: unknown): value is string {
  // 上限盖住最长的那种:隐藏任务工作区的 pty 会话 id(`<固定 id>~<机器>:<任务>:<会话>`,约 150 字)。
  return typeof value === 'string' && value.length >= 8 && value.length <= 256 && !/[\s/\\]/.test(value);
}

class MachineRegistry {
  /**
   * 观察得到:界面 / reaction 读过一个 id 的机器,它登记到某台机器、被忘掉时读的人会被告知。别的机器的项目清单常在界面
   * 之后才到 —— 冷启动先恢复屏上的块,那台机器的项目后登记 —— 读的那一刻答的是「本机」,不告知就一直错着(屏上那条
   * 别的机器上的会话没人订,那台机器把它当没人看停掉,#92)。只记实体 id(collectEntityIds),量是那台机器上的实体数。
   */
  private readonly owner = observable.map<string, string>({}, { deep: false });
  /**
   * #581 这台电脑自己的实体(本机项目表里读到的、本机新建的):别的机器 ❌ 认领它们。一条设备行的账号副本里可能写着
   * 这台电脑的项目 id(同一个库换了设备 id:换 tier、重新登记,旧行还挂着),跨机器的调用与应答也会带上本机的 id ——
   * 被记到那台名下,本机项目就被错路由到那台,那台被移除时它还会从项目表里被拿掉。
   */
  private readonly local = observable.set<string>();

  /** 每台机器都有、id 写死的实体(见文件末尾的换名);它们本身永不登记。 */
  constructor(readonly fixedIds: readonly string[] = []) {
    // 一次登记 / 忘掉是一次变化:读的人在它做完之后才重算一遍,❌ 每个 id 一遍。
    makeObservable(this, { register: action, propose: action, forgetMachine: action, claimLocal: action });
  }

  /** 那台机器自己说的(连着时读到的它的清单、它的应答与推送):这些 id 是它的(这台电脑自己的除外,见 claimLocal)。 */
  register(deviceId: string, ids: Iterable<string>): void {
    for (const id of ids) {
      if (looksLikeEntityId(id) && !this.fixedIds.includes(id) && !this.local.has(id)) this.owner.set(id, deviceId);
    }
  }

  /**
   * 别人转述的(那台没连着时账号上记着的那份、App 交来的文件夹所在机器、发到那台机器去的参数):只给还没主的 id 定主。
   * 同一台机器可能挂着两条设备行(重装 / 换了设备 id,旧行还在),旧行的账号副本照样写着那批 id —— 让它改主,
   * 每次设备列表一刷新,项目就被旧行抢走、它的工作区和会话却还在活的那台名下,一次调用里的 id 分到两台机器上。
   * 主只由那台机器自己的回答改(register),与侧栏「连着的那台优先于离线的旧行」(groupRowOrder)同一条。
   */
  propose(deviceId: string, ids: Iterable<string>): void {
    for (const id of ids) {
      if (looksLikeEntityId(id) && !this.fixedIds.includes(id) && !this.local.has(id) && !this.owner.has(id)) this.owner.set(id, deviceId);
    }
  }

  /** 这些 id 是这台电脑的:之后谁也认领不走,已经被记到别的机器名下的撤回来。 */
  claimLocal(ids: Iterable<string>): void {
    for (const id of ids) {
      this.local.add(id);
      this.owner.delete(id);
    }
  }

  /** 这台电脑自己的(它认领过的,或固定 id 的本机那一份):`machineOf` 为 null 还可能只是没人认领。 */
  isLocal(id: string): boolean {
    return this.local.has(id) || this.fixedIds.includes(id);
  }

  /** 那台机器被移除 / 换了账号:忘掉它的 id。 */
  forgetMachine(deviceId: string): void {
    for (const [id, owner] of [...this.owner]) if (owner === deviceId) this.owner.delete(id);
  }

  /** 从那台机器来的一份数据(应答 / 推送 / 发过去的参数):把里面的实体 id 记到它名下。 */
  absorb(deviceId: string, value: unknown): void {
    const ids: string[] = [];
    collectEntityIds(value, ids);
    this.register(deviceId, ids);
  }

  /** 这个 id(或 pty 会话 id)在哪台机器上;null = 本机 / 不认识。 */
  machineOf(id: string): RoutedMachine {
    const aliased = machineOfAlias(id, this.fixedIds);
    if (aliased) return aliased;
    const direct = this.owner.get(id);
    if (direct) return direct;
    const colon = id.indexOf(':');
    if (colon > 0) return this.owner.get(id.slice(0, colon)) ?? null;
    return null;
  }

  /** Unlike routing, storage must not guess local while the project list is still loading. */
  sessionOwner(id: string, projectId: string): RoutedMachine | undefined {
    return this.machineOf(id) ?? this.machineOf(projectId)
      ?? (this.local.has(projectId) || this.fixedIds.includes(projectId) ? null : undefined);
  }

  /** 这次调用该走哪台机器。 */
  route(channel: string, args: readonly unknown[]): RoutedMachine {
    if (windowOnlyChannel(channel)) return null;
    const found = new Set<string>();
    this.scan(args, found, 0, { nodes: 0 });
    if (found.size === 0) return null;
    if (found.size > 1) throw new MachineRoutingConflictError(channel, [...found]);
    return [...found][0]!;
  }

  private scan(value: unknown, found: Set<string>, depth: number, budget: { nodes: number }): void {
    if (budget.nodes++ > MAX_WALK_NODES || depth > MAX_WALK_DEPTH) return;
    if (typeof value === 'string') {
      const machine = looksLikeEntityId(value) ? this.machineOf(value) : null;
      if (machine) found.add(machine);
      return;
    }
    if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return;
    if (Array.isArray(value)) {
      for (const item of value) this.scan(item, found, depth + 1, budget);
      return;
    }
    for (const child of Object.values(value as Record<string, unknown>)) this.scan(child, found, depth + 1, budget);
  }
}

/** 一份数据里的实体 id(按 ENTITY_KEYS / OWNER_KEYS 的规矩)。 */
export function collectEntityIds(value: unknown, out: string[], depth = 0, budget = { nodes: 0 }): void {
  if (budget.nodes++ > MAX_WALK_NODES || depth > MAX_WALK_DEPTH) return;
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return;
  if (Array.isArray(value)) {
    for (const item of value) collectEntityIds(item, out, depth + 1, budget);
    return;
  }
  const record = value as Record<string, unknown>;
  const owned = OWNER_KEYS.some((key) => looksLikeEntityId(record[key]));
  for (const [key, child] of Object.entries(record)) {
    if (ENTITY_KEYS.has(key) || (key === 'id' && owned)) {
      if (looksLikeEntityId(child)) out.push(child);
      continue;
    }
    if (child && typeof child === 'object') collectEntityIds(child, out, depth + 1, budget);
  }
}

/**
 * 订阅频道 `<事件>.<topic>` 在哪台机器上。事件总线(shared/lib/ipc/events.ts)交给适配器的是拼好的频道、
 * ❌ 不单给 topic —— 所以按频道认,不能只看 topic 参数(隐藏任务工作区的 pty 输出就是这么丢的:
 * 频道没换名就去每台机器上订 `pty:data.<别名>`,那台机器只推 `pty:data.<固定 id>`)。
 */
export function machineOfChannel(registry: MachineRegistry, channel: string): RoutedMachine {
  const dot = channel.indexOf('.');
  return dot > 0 ? registry.machineOf(channel.slice(dot + 1)) : null;
}

export const machineRegistry = new MachineRegistry([IMPLICIT_SESSION_HOME_PROJECT_ID]);

// ── 每台机器都有、id 写死的那几个实体 ─────────────────────────────────────────────
// 会话页宿主有一个 id 固定的隐藏项目(没选文件夹时会话跑在它里面,session-home-project.ts)。本机有,每台
// 别的机器也有,id 一模一样 —— 按 id 选线就分不清了。所以在机器边界上给它换个名字:从那台机器来的
// `<固定 id>` 在这边叫 `<固定 id>~<机器>`,发过去时换回来(pty 会话 id 的项目段同理)。只换这一个值,
// 其余一概原样。

const MACHINE_ALIAS_SEPARATOR = '~';

export function aliasFixedId(fixedId: string, deviceId: string): string {
  return `${fixedId}${MACHINE_ALIAS_SEPARATOR}${deviceId}`;
}

/** `<固定 id>~<机器>` → 那台机器;不是别名 = null。 */
function machineOfAlias(value: string, fixedIds: readonly string[]): string | null {
  for (const fixedId of fixedIds) {
    if (value.startsWith(fixedId + MACHINE_ALIAS_SEPARATOR)) {
      const rest = value.slice(fixedId.length + 1);
      const colon = rest.indexOf(':');
      return colon === -1 ? rest : rest.slice(0, colon);
    }
  }
  return null;
}

type StringMapper = (value: string) => string;

/** 深拷贝时只改需要改的字符串;一处都没改就原样返回同一个对象。 */
function mapStrings<T>(value: T, map: StringMapper, depth = 0): T {
  if (typeof value === 'string') return map(value) as T;
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value) || depth > 12) return value;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item: unknown) => {
      const mapped = mapStrings(item, map, depth + 1);
      if (mapped !== item) changed = true;
      return mapped;
    });
    return (changed ? next : value) as T;
  }
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const mapped = mapStrings(child, map, depth + 1);
    if (mapped !== child) changed = true;
    next[key] = mapped;
  }
  return (changed ? next : value) as T;
}

/** 这台机器的边界换名:发出去(别名 → 固定 id)与收进来(固定 id → 别名)。 */
export function machineIdCodec(deviceId: string, fixedIds: readonly string[]) {
  const toAlias = new Map(fixedIds.map((id) => [id, aliasFixedId(id, deviceId)]));
  const fromAlias = new Map(fixedIds.map((id) => [aliasFixedId(id, deviceId), id]));
  const rewrite = (table: Map<string, string>): StringMapper => (value) => {
    const exact = table.get(value);
    if (exact !== undefined) return exact;
    const colon = value.indexOf(':');
    if (colon > 0) {
      const head = table.get(value.slice(0, colon));
      if (head !== undefined) return head + value.slice(colon);
    }
    return value;
  };
  /** 事件频道名 `<事件>.<topic>`:只换 topic 那一段。 */
  const rewriteChannel = (map: StringMapper) => (channel: string): string => {
    const dot = channel.indexOf('.');
    if (dot <= 0) return channel;
    const topic = channel.slice(dot + 1);
    const mapped = map(topic);
    return mapped === topic ? channel : channel.slice(0, dot + 1) + mapped;
  };
  const outbound = rewrite(fromAlias);
  const inbound = rewrite(toAlias);
  return {
    outbound: <T>(value: T): T => mapStrings(value, outbound),
    inbound: <T>(value: T): T => mapStrings(value, inbound),
    outboundChannel: rewriteChannel(outbound),
    inboundChannel: rewriteChannel(inbound),
  };
}

const codecs = new Map<string, ReturnType<typeof machineIdCodec>>();

/** 这台机器的边界换名(按机器缓存一份)。 */
export function machineCodec(deviceId: string): ReturnType<typeof machineIdCodec> {
  let codec = codecs.get(deviceId);
  if (!codec) codecs.set(deviceId, (codec = machineIdCodec(deviceId, machineRegistry.fixedIds)));
  return codec;
}
