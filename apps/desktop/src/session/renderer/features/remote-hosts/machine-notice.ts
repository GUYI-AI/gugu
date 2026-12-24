// #137 选着的那台机器此刻用不了,说给人听的那一条提示(右下角的统一提示条,❌ 输入框下面的一行字):
// 一台机器一条,同一条原地换 —— 重连中(第几次)→ 离线 / 失败,或 → 已连上,❌ 每一步各发一条。
// 纯函数(翻译注入)+ 一个把它挂到统一出口上的 hook;每条判据都有单测。
import { useEffect } from 'react';
import type { ServerMachineNotice } from '@gugu/core/cloud/serverMachineHealth';
import type { DeviceServerUpdate } from '@gugu/core/shared/types/deviceHost';
import { dismissNotice, notify, type Notice } from '@/lib/notices';
import { openDeviceRecovery } from '@/lib/deviceActionsIntent';
import { isSshAttention, machineBlockIsStatus, machineNoticeLabel, machineUnavailableReason, type HostConnectionState, type Translate } from './connection-status';

/**
 * 正在连 / 重连的提示等这么久才出现:一次转瞬的重连(几百毫秒)不值得打扰人 ——
 * 出现又消失的提示本身就是闪烁。已经出现了的,后面的变化立刻换,不再等。
 */
const CONNECTING_NOTICE_DELAY_MS = 2_500;

export type MachineNoticeSpec = Pick<Notice, 'title' | 'description' | 'tier' | 'waiting' | 'action'> & {
  /** 是个「还在试」的状态:先等 CONNECTING_NOTICE_DELAY_MS 看会不会自己好。 */
  delayed: boolean;
};

type MachineNoticeInput = {
  /** null = 名下已经没有这台机器(设备行不在了):按「用不了」说,❌ 当没事。 */
  connection: HostConnectionState | null;
  label: string | null;
  /** 到那台机器的线自上次连通以来拨过几次(RemoteHostsStore.dialsSinceOpen)。 */
  dials: number;
  wakeFailure?: string | null;
  signInExpiredAt?: string | null;
  notices?: readonly ServerMachineNotice[];
  serverUpdate?: DeviceServerUpdate;
  /** 要先登录时提示条上那一段「登录」(登录的提问浮在窗口顶上那张卡片里)。 */
  signIn?: () => void;
  deviceId?: string;
  /** The composer holds unsent words or files: the notice says they are kept, ❌ when there is nothing to keep. */
  hasDraft?: boolean;
  translate: Translate;
}

export function machineNotice(input: MachineNoticeInput): MachineNoticeSpec | null {
  const { connection, label, dials, translate, serverUpdate: update, signIn, deviceId } = input;
  const versionNotice = machineNoticeLabel(input.notices, label ?? '', translate, { connection, protocolOnly: true, serverUpdate: update });
  if (versionNotice) {
    const updateReady = update?.state === 'ready' && !input.notices?.some(notice => notice.kind === 'desktop-too-old');
    return { title: versionNotice, tier: updateReady ? 'info' : 'error', waiting: false, delayed: false };
  }
  if (connection === 'connected' || connection === 'disconnected') return null;
  const trying = connection === 'connecting' || connection === 'reconnecting';
  // 第一次拨不算「重试」;连上过的机器断了,拨的每一次都是。
  const retries = connection === 'connecting' ? dials - 1 : dials;
  return {
    title: noticeTitle(input),
    description: noticeDescription(trying ? retries : 0, input.hasDraft === true && sendWaitsFor(connection, input.signInExpiredAt), translate),
    // 离线 / 休眠 / 正在连只是那台此刻用不了;叫醒没成、要先登录、版本太旧是要人知道、可能要人去做点什么的事。
    tier: machineBlockIsStatus(connection, input.signInExpiredAt) ? 'info' : 'error',
    waiting: trying || connection === 'waking' || connection === 'updating',
    action: connection === 'sign-in' && signIn ? { label: translate('remoteHost.signIn'), onClick: signIn }
      : deviceId && (isSshAttention(connection) || connection === 'update-failed') ? {
          label: translate('remoteHost.ssh.settings'), onClick: () => openDeviceRecovery(deviceId),
        } : undefined,
    delayed: trying,
  };
}

/** This notice follows the live link, including backoff between dials. Failed content reads use their own copy. */
function noticeTitle({ connection, label, translate, wakeFailure, signInExpiredAt }: MachineNoticeInput): string {
  if (connection === 'reconnecting') {
    return translate('remoteHost.status.reconnecting', { device: label ?? translate('session.remoteDevice') });
  }
  return machineUnavailableReason(connection, label, translate, wakeFailure, signInExpiredAt);
}

/** The second line: which retry this is while dialing, else that the words in the box are kept. */
function noticeDescription(retries: number, draftKept: boolean, translate: Translate): string | undefined {
  if (retries >= 1) return translate('remoteHost.status.attempt', { count: retries });
  return draftKept ? translate('session.remoteDeviceDraftKept') : undefined;
}

/** The machine will be back (or can be updated) and the send waits for it: the notice says the words are kept, ❌ over an empty box. */
function sendWaitsFor(connection: HostConnectionState | null, signInExpiredAt: string | null | undefined): boolean {
  if (connection === 'offline') return signInExpiredAt === undefined;
  return connection === null || connection === 'waking' || connection === 'updating' || connection === 'update-failed' || connection === 'outdated';
}

const noticeKey = (deviceId: string) => `machine:${deviceId}`;

/** 现在在屏幕上(或排着要出现)的机器提示的 key → 有几个新建框在用它。最后一个走了才收。 */
const users = new Map<string, number>();
/** 提示已经出现过、还没结束的机器:恢复时才说「已连上」。用户关过的同一状态不再回到卡片叠,由通知中心记(lib/notices)。 */
const live = new Set<string>();
/** Machines already seen connected since their last problem: said once, so a second box leaves the 「已连上」 toast up. */
const settled = new Set<string>();
/** 在等「会不会自己好」的机器:最新的内容 + 那一个计时。内容变了只换内容,❌ 重新计时(第几次每拨一次就变)。 */
const pending = new Map<string, { spec: MachineNoticeSpec; timer: ReturnType<typeof setTimeout> }>();

function clearPending(deviceId: string): void {
  const waiting = pending.get(deviceId);
  if (!waiting) return;
  clearTimeout(waiting.timer);
  pending.delete(deviceId);
}

function show(deviceId: string, spec: MachineNoticeSpec): void {
  live.add(deviceId);
  settled.delete(deviceId);
  notify({
    key: noticeKey(deviceId),
    title: spec.title,
    description: spec.description,
    tier: spec.tier,
    waiting: spec.waiting,
    action: spec.action,
    ongoing: true,
  });
}

/**
 * 把选着的机器的状况挂到统一提示条上。须在每次渲染都读到最新读数的地方调用(observer 组件里)。
 * `spec` 为 null = 连着 / 没选别的机器。换了机器 / 新建框走了:收掉它的提示。
 */
export function useMachineNotice(deviceId: string | null, label: string, spec: MachineNoticeSpec | null, translate: Translate): void {
  useEffect(() => {
    if (!deviceId) return;
    users.set(deviceId, (users.get(deviceId) ?? 0) + 1);
    return () => {
      const left = (users.get(deviceId) ?? 1) - 1;
      if (left > 0) return void users.set(deviceId, left);
      users.delete(deviceId);
      // 同一次提交里旧新建框卸载、新的接上(比如整页换成对话页的创建草稿):别在这中间把提示收了又立刻重发(那是一次闪烁)。
      // 等这一拍过完再看还有没有人在用。
      queueMicrotask(() => {
        if (users.has(deviceId)) return;
        clearPending(deviceId);
        if (live.delete(deviceId)) dismissNotice(noticeKey(deviceId));
      });
    };
  }, [deviceId]);

  const signature = spec ? JSON.stringify([spec.title, spec.description ?? null, spec.tier, spec.waiting, spec.action?.label ?? null]) : null;
  useEffect(() => {
    if (!deviceId) return;
    if (!spec) {
      clearPending(deviceId);
      // 出现过的问题好了:在原来那一条上换成「已连上」(换了状态,关过的也算新的一条)。根本没出现过的(一眨眼就好了)不说。
      if (live.delete(deviceId)) notify({ key: noticeKey(deviceId), title: translate('remoteHost.status.connected', { device: label }), tier: 'success' });
      // Connected: a card closed before this window opened is over too.
      else if (!settled.has(deviceId)) dismissNotice(noticeKey(deviceId));
      settled.add(deviceId);
      return;
    }
    if (!spec.delayed || live.has(deviceId)) {
      clearPending(deviceId);
      return show(deviceId, spec);
    }
    const waiting = pending.get(deviceId);
    if (waiting) {
      waiting.spec = spec;
      return;
    }
    const timer = setTimeout(() => {
      const latest = pending.get(deviceId);
      pending.delete(deviceId);
      if (latest) show(deviceId, latest.spec);
    }, CONNECTING_NOTICE_DELAY_MS);
    pending.set(deviceId, { spec, timer });
    // 按提示的内容重跑:spec 每次渲染都是新对象,signature 才是变没变。translate 只在切换语言时换(use-session-messages),
      }, [deviceId, signature, translate]);
}
