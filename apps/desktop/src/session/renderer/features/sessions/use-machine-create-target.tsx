// #6264 一套工作台:「在别的机器上新建」的那一截。新建页、项目页、对话里派任务共用这一份 —— 输入框、agent 选择、
// 发送都是本机那一套,只是数据问那台机器(LibraryHost + rpc 按实体所在机器路由)。
// 项目与机器解耦:这里不再按路径找 / 建项目。选了项目时,那台机器上它绑的本地项目由项目块的文件夹选择定好了(projectId);
// 没选项目 = 那台机器的任务工作区(#609)。
import { sshLinkNoticeReason } from '@/lib/sshLinkNotice';
import { replica, useReplica } from '@/lib/replica';
import { onMachineReconnected } from '@renderer/lib/machine-clients';
import { cloudWakeFailureText, TOO_OLD_CODES } from '@renderer/features/remote-hosts/connection-status';
import { machineNotice, useMachineNotice } from '@renderer/features/remote-hosts/machine-notice';
import { remoteErrorCode } from '@renderer/features/remote-hosts/remote-failure-copy';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { machineLibraryHost, type LibraryHost } from '@renderer/features/library/library-host';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { ImplicitSessionHomeProjectError } from './implicit-session-home-project';

type Translate = ReturnType<typeof useSessionMessages>['translate'];

/**
 * 隐藏工作区失败的展示边界:稳定语义码映射成本地化外壳,未知错误保留可诊断的原文作为 detail。
 */
export function describeImplicitProjectFailure(failure: unknown, translate: Translate): string {
  if (failure instanceof ImplicitSessionHomeProjectError) {
    switch (failure.reason) {
      case 'unavailable':
        return translate('session.homeProjectUnavailable');
      case 'pending':
        return translate('session.homeProjectPending');
      case 'create-failed':
        return translate('session.homeProjectCreateFailed');
      case 'open-failed':
        return failure.detail
          ? translate('session.homeProjectOpenFailedDetail', { detail: failure.detail })
          : translate('session.homeProjectOpenFailed');
    }
  }
  return translate('session.homeProjectFailed', {
    detail: failure instanceof Error ? failure.message : String(failure)
  });
}

/**
 * 在别的机器上准备项目失败:线上的事(那台机器的咕咕 server 太旧 / 此刻问不到)说成人话,
 * ❌ 把传输层的原文(英文的「连接已断开」之类)摆给人;那台机器自己答的失败照旧走上面那条。
 */
function describeMachineProjectFailure(failure: unknown, device: string, translate: Translate): string {
  if (failure instanceof ImplicitSessionHomeProjectError) return describeImplicitProjectFailure(failure, translate);
  const code = remoteErrorCode(failure);
  if (code && TOO_OLD_CODES.has(code)) return translate('deviceScope.serverTooOld', { device });
  if (!code) return translate('deviceScope.unreachable', { device });
  return describeImplicitProjectFailure(failure, translate);
}

type MachineCreateTarget = {
  deviceId: string;
  /** 那台机器上这个项目的本地项目(项目块定好的);缺省 = 那台机器的任务工作区。 */
  projectId?: string;
};

/** That machine's task workspace (#609), ensured again on reconnect or a new composer (it may have come back without it). */
const machineSessionWorkspace = replica({
  name: 'machineTaskWorkspace',
  scope: 'account',
  networkMode: 'always',
  read: async (_owner, deviceId: string): Promise<string> => {
    const id = await remoteHostsStore.ensureSessionWorkspace(deviceId);
    if (!id) throw new ImplicitSessionHomeProjectError('unavailable');
    return id;
  },
  fresh: Infinity,
  watch: { group: (deviceId) => deviceId, start: (_owner, deviceId) => onMachineReconnected(deviceId, () => { void machineSessionWorkspace.refresh(deviceId); }) },
});

export type MachineCreateContext = {
  /** 那台机器上的项目 id(解析中 / 失败时为 undefined)。 */
  projectId: string | undefined;
  /** 那台机器上准备项目失败的原因(此刻能连上、但项目没准备成);要原样摆在新建框下面。 */
  blockReason: string | null;
  /**
   * 所选那台机器此刻用不了(离线 / 休眠 / 正在连 / 要先登录 / 版本太旧…):挡住发送、草稿留着,
   * 原因由统一提示条里它的那一条说(machine-notice.ts),❌ 在输入框下面再画一行。
   */
  blocked: boolean;
  isContextPending: boolean;
  host: LibraryHost;
  machine: { deviceId: string; label: string };
};

/** 所选机器上的项目、阻塞原因与数据宿主。`target` 为 null(本机)时返回 null。 */
export function useMachineCreateContext(target: MachineCreateTarget | null): MachineCreateContext | null {
  const { translate } = useSessionMessages();
  const device = target ? remoteHostsStore.device(target.deviceId) : null;
  const connection = target ? remoteHostsStore.connectionState(target.deviceId) : null;
  const connected = connection === 'connected';
  // #7199 选了一台睡着的云电脑做目标 ❌ 当场叫醒:新建框里开始输入才叫(useWakeCloudOnInput,看一眼不该扣积分);
  // 醒了线自己连上、项目照常解析、发送键自己亮;草稿一直留着。
  // Held while the machine is away (❌ "not known" every time the line drops); a failed read again is no project.
  const workspace = useReplica(machineSessionWorkspace, target && !target.projectId ? [target.deviceId] : null, { read: connected });
  const failure = workspace.state === 'error' || workspace.state === 'value' ? workspace.error : null;
  const label = device?.label ?? target?.deviceId ?? '';
  useMachineCreateNotice(target, device, connection, label, translate);
  if (!target) return null;
  return {
    projectId: target.projectId ?? (workspace.state === 'value' && !failure ? workspace.value : undefined),
    // 它一回来发送键自己亮。
    blockReason: failure ? describeMachineProjectFailure(failure, label, translate) : null,
    blocked: !connected,
    isContextPending: connected && !target.projectId && workspace.state === 'unknown',
    host: machineCreateLibraryHost(target.deviceId, label, connected, device),
    machine: { deviceId: target.deviceId, label },
  };
}

function machineCreateLibraryHost(
  deviceId: string,
  label: string,
  connected: boolean,
  device: ReturnType<typeof remoteHostsStore.device> | null,
): LibraryHost {
  return machineLibraryHost({
    deviceId,
    deviceLabel: label,
    online: connected,
    lastSeenAt: device?.lastSeenAt ?? null,
    hostKind: device?.hostKind,
  });
}

function useMachineCreateNotice(
  target: MachineCreateTarget | null,
  device: ReturnType<typeof remoteHostsStore.device> | null,
  connection: ReturnType<typeof remoteHostsStore.connectionState> | null,
  label: string,
  translate: Translate,
): void {
  // 选着的机器掉线了:右下角那条提示说(重连第几次 → 离线 / 失败,或 → 已连上),输入框照旧可写、写好的内容留着(不重挂)。
  // Actionable SSH notices belong to the shared device card. A deliberate disconnect stays quiet.
  const sharedNotice = device?.sshLink && sshLinkNoticeReason(device.sshLink);
  useMachineNotice(
    sharedNotice || connection === 'disconnected' ? null : target?.deviceId ?? null,
    label,
    target
      ? machineNotice({
          connection,
          label: device?.label ?? null,
          dials: remoteHostsStore.dialsSinceOpen(target.deviceId),
          wakeFailure: wakeFailureLine(target.deviceId, label, translate),
          signInExpiredAt: device?.signInExpiredAt,
          notices: device?.notices,
          serverUpdate: device?.sshLink ? undefined : device?.serverUpdate,
          deviceId: target.deviceId,
          signIn: () => void remoteHostsStore.signIn(target.deviceId),
          translate,
        })
      : null,
    translate
  );
}

/** #7199 叫醒那台云电脑没成时,新建框里那一句(积分用完 / 等满了 / 管家原话);没在叫 / 叫醒了 = null。 */
function wakeFailureLine(deviceId: string, label: string, translate: Translate): string | null {
  const failure = remoteHostsStore.wakeFailure(deviceId);
  return failure ? cloudWakeFailureText(failure, label, translate) : null;
}

/** 新建框在所选机器上的那几项;本机(`context` 为 null)时用本机的,宿主自己的阻塞原因优先。 */
export function machineComposerProps(
  context: MachineCreateContext | null,
  local: { projectId: string | undefined; blockReason?: string | null; isContextPending?: boolean }
) {
  const localBlock = local.blockReason ?? null;
  return {
    projectId: context ? context.projectId : local.projectId,
    blockReason: localBlock ?? context?.blockReason ?? null,
    blocked: context?.blocked ?? false,
    isContextPending: Boolean(local.isContextPending) || (context?.isContextPending ?? false),
    machine: context?.machine ?? null,
  };
}
