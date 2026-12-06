import { runInAction } from 'mobx';
import type { LiveSettingResult } from '@gugu/session-core/acp';
import type { Result } from '@gugu/session-shared';
import { getAcpRuntimeClient } from '@renderer/lib/acp/runtime-client';
import { toast } from '@renderer/lib/hooks/use-toast';
import { rpc } from '@renderer/lib/ipc';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { failureReason, failureText } from '../gugu-reason';
import { modelSettingRejection } from '../session-config/model-setting-rejection';
import type { AcpChatStore } from './acp-chat-store';
import { describeFailureCause } from './acp-chat-store-helpers';

/**
 * `AcpChatStore`'s live settings: model, permission mode, effort and Fast, on the live session, chosen while it
 * starts, or recorded while it is stopped. The store keeps a same-named delegate for each exported function here,
 * with its MobX annotation, so actions and `this` are what they were.
 */
type SettingsHost = Pick<AcpChatStore,
  | 'session' | 'sessionId' | 'runtimeSessionId' | 'runtimeView' | 'starting' | 'startupChoice' | 'detachedPermissionTier'
  | 'pendingPermissionMode' | 'modelSettingError' | '_modelSettingRecovery' | '_permissionModeRequestId'
  | '_requireSession' | '_toastError'>;
type LiveSettingOutcome = Awaited<ReturnType<AcpChatStore['setModel']>>;
type AcpFailureTitle = Parameters<AcpChatStore['_toastError']>[0];

/**
 * provider 已确认的活设置 → 会话记录。
 *
 * ⚠️ 少了这一步,重开(app 重启 / 进程重拉 / 重载)时两条启动路读到的仍是建会话时那一档,
 * 运行时在 `session/load` 上把它重新下发 ⇒ 会话**悄悄回退**;权限那一维会回退到比用户
 * 最后一次选的**更松**的档。只在 `applied` 之后调,❌ 不乐观写(见主进程 record-live-session-setting)。
 * 分叉的侧边聊天(`runtimeView`)不落库:它借的是来源会话的 id,写了等于改来源那条的记录。
 *
 * 写失败只报错不回滚:活会话上已经生效了,回滚活会话等于再改一次用户的设置。
 */
async function recordLiveSetting(
  store: SettingsHost,
  setting: Parameters<typeof rpc.sessions.recordLiveSessionSetting>[1],
): Promise<void> {
  if (store.runtimeView) return;
  try {
    await rpc.sessions.recordLiveSessionSetting(store.sessionId, setting);
  } catch (error: unknown) {
    store._toastError('acpFailure.changeSetting', error);
  }
}

/**
 * #6552 会话还在起时的一次选择:交给运行时,由启动在 `session/new` 之后设这一维的那一步采用
 * (与新建会话设记录里的值是同一步),应答在启动落定时回来,形状与活会话热切相同。
 * 界面先显示选的值;没设成就撤回,并照活会话那样报错。
 */
async function chooseAtStartup(
  store: SettingsHost,
  dimension: 'model' | 'effort',
  value: string,
  title: AcpFailureTitle,
): Promise<LiveSettingOutcome> {
  const previous = store.startupChoice;
  runInAction(() => {
    store.startupChoice = { ...previous, [dimension]: value };
  });
  const rollback = () => runInAction(() => {
    if (store.startupChoice[dimension] === value) store.startupChoice = previous;
  });
  try {
    const client = await getAcpRuntimeClient(machineRegistry.machineOf(store.runtimeSessionId));
    const result = await client.setModelOption({
      sessionId: store.runtimeSessionId,
      dimension,
      value,
    });
    if (!result.success) rollback();
    return settleLiveSetting(store, title, result);
  } catch (error: unknown) {
    rollback();
    store._toastError(title, error);
    return null;
  }
}

/**
 * 三维实时设置的公共尾巴 —— 运行时把结局送回来了,这里只负责**分流**,❌ 不折成文案。
 *
 * · `applied`          ⇒ 成了;带着生效值交给调用方 —— 模型那一维的调用方要据此让会话记录跟上(#6182),❌ 别吞成 null。
 * · `restart_required` ⇒ **不是错误**:这一维在这一家上只能重开会话才换得成。
 *   ⇒ 原样交给调用方,由它把「已有的那个重启动作」摆到用户面前。
 *   ⚠️ 这里曾经是一句 `_toastError('…must be explicitly restarted…')` —— 一句**没有任何动作**
 *      的错误提示:产品告诉用户「必须先重启会话」,而那句话里点不到任何东西(#5556,
 *      owner 亲手撞到)。重启这件事产品**早就有**(`requestSessionReload`,会话标题菜单里那个),
 *      缺的只是这条状态和那个动作之间的线。⇒ 分流在这里,接线在 `acp-chat-panel`。
 * · `pending_next_turn` ⇒ provider 已接下、下一轮才用:提示「下次回复生效」,并像 `applied` 一样交回请求值 ——
 *   它就是之后每一轮(含重开)的那一档,记录要跟上(#4846)。
 */
function settleLiveSetting(
  store: SettingsHost,
  title: AcpFailureTitle,
  result: { success: true; data: LiveSettingResult } | { success: false; error: unknown },
): LiveSettingOutcome {
  if (!result.success) {
    store._toastError(title, result.error);
    return null;
  }
  if (result.data.status === 'applied') {
    return { kind: 'applied', effectiveValue: result.data.effectiveValue };
  }
  if (result.data.status === 'restart_required') {
    return { kind: 'restart-required', requestedValue: result.data.requestedValue };
  }
  toast({ title: translateSessionMessage('acpNotice.pendingNextTurn', { value: result.data.requestedValue }) });
  return { kind: 'applied', effectiveValue: result.data.requestedValue };
}

/** The value a live setting now holds for every turn from the next one on: applied now, or accepted for the next turn. */
function acceptedValue(result: { success: true; data: LiveSettingResult } | { success: false; error: unknown }): string | null {
  if (!result.success) return null;
  if (result.data.status === 'applied') return result.data.effectiveValue;
  return result.data.status === 'pending_next_turn' ? result.data.requestedValue : null;
}

function settleModelChange(
  store: SettingsHost,
  result: Result<LiveSettingResult, unknown>,
): LiveSettingOutcome {
  // The menu locks during a turn; this is the turn that started while it was open. Nothing is wrong with the
  // model or the session, so nothing stays on the picker.
  if (!result.success && (result.error as { cause?: { name?: unknown } }).cause?.name === 'LiveSettingBusy') {
    toast({ title: translateSessionMessage('composer.modelBusy') });
    return null;
  }
  const rejection = result.success ? null : modelSettingRejection(result.error);
  const reason = result.success ? undefined : describeFailureCause(result.error);
  const displayReason = rejection ? reason?.split('\n')[0] : reason;
  runInAction(() => {
    if (!result.success) {
      store.modelSettingError = failureReason(displayReason ?? '')
        ? failureText(displayReason ?? '', translateSessionMessage)
        : translateSessionMessage('sessionError.settingFailedRetry');
    } else if (result.data.status !== 'restart_required') {
      store.modelSettingError = null;
    }
  });
  if (!result.success && rejection) {
    store._toastError('acpFailure.changeModel', result.error, displayReason);
    return rejection;
  }
  return settleLiveSetting(store, 'acpFailure.changeModel', result);
}

export async function setModel(store: SettingsHost, model: string): Promise<LiveSettingOutcome> {
  if (!store.session && store.starting) return chooseAtStartup(store, 'model', model, 'acpFailure.changeSetting');
  // 没有活会话(起不来、或已经停了):换模型不需要它 —— 这一维只能按记录重开,交给调用方那条
  // 「宿主先写记录、再停、再起」的重开路。❌ 不拿「not connected」拦:记着的模型下架后会话正是因此
  // 起不来,拦下就等于这条会话永远换不走(2026-10-02 生产实撞)。
  const session = store.session;
  if (!session) return { kind: 'restart-required', requestedValue: model };
  try {
    store._modelSettingRecovery = false;
    const result = await session.setModelOption('model', model);
    return settleModelChange(store, result);
  } catch (error: unknown) {
    const rejection = modelSettingRejection(error);
    const reason = describeFailureCause(error);
    const displayReason = rejection ? reason?.split('\n')[0] : reason;
    runInAction(() => {
      store.modelSettingError = failureReason(displayReason ?? '')
          ? failureText(displayReason ?? '', translateSessionMessage)
          : translateSessionMessage('sessionError.settingFailedRetry');
    });
    store._toastError('acpFailure.changeModel', error, displayReason);
    return rejection;
  }
}

export async function setMode(store: SettingsHost, modeId: string): Promise<LiveSettingOutcome> {
  // A stopped session records its next permission mode without starting a process.
  // #7342 A stopped session still has an operable permission selector. During startup, however, the args are already sent and changing only the row would disagree with the live process.
  if (store.detachedPermissionTier !== null) {
    await recordLiveSetting(store, { dimension: 'permission', modeId });
    return null;
  }
  const session = store._requireSession('acpFailure.changeSetting');
  if (!session) return null;
  // 回合中改权限模式 ⇒ 排队记为「下一回合生效」,getter/notice 投影这个队首;落定后按结局清留。
  const activeTurnId = session.sessionState.current().activeTurnId;
  const requestId = ++store._permissionModeRequestId;
  if (activeTurnId) store.pendingPermissionMode = { modeId, turnId: activeTurnId, requestId };
  const clearPending = () => {
    if (store.pendingPermissionMode?.requestId === requestId) store.pendingPermissionMode = null;
  };
  try {
    const result = await session.setModeOption(modeId);
    if (!result.success) {
      clearPending();
      if ((result.error as { cause?: { name?: unknown } }).cause?.name === 'LiveSettingBusy') {
        toast({ title: translateSessionMessage('acpNotice.permissionBusy') });
      } else store._toastError('acpFailure.changeSetting', result.error);
      return null;
    }
    const setting = result.data;
    // Accepted for the next reply: the selector keeps showing it for the rest of this turn (`permissionMode`), and the
    // record follows now, since every later turn, a restart's included, starts with it.
    if (setting.status === 'pending_next_turn') {
      await recordLiveSetting(store, { dimension: 'permission', modeId: setting.requestedValue });
      return null;
    }
    clearPending();
    if (setting.status === 'restart_required') return { kind: 'restart-required', requestedValue: setting.requestedValue };
    // Save the provider's applied value.
    await recordLiveSetting(store, { dimension: 'permission', modeId: setting.effectiveValue });
  } catch (error: unknown) {
    clearPending();
    store._toastError('acpFailure.changeSetting', error);
  }
  return null;
}

export async function setEffort(store: SettingsHost, effort: string): Promise<LiveSettingOutcome> {
  if (!store.session && store.starting) {
    const outcome = await chooseAtStartup(store, 'effort', effort, 'acpFailure.changeSetting');
    if (outcome?.kind === 'applied') {
      await recordLiveSetting(store, { dimension: 'effort', value: outcome.effectiveValue });
    }
    return outcome;
  }
  const session = store._requireSession('acpFailure.changeSetting');
  if (!session) return null;
  try {
    const result = await session.setModelOption('effort', effort);
    // Refused during a turn where its mid-turn effect was not measured (`busy: 'reject'`): say why, not "failed".
    if (!result.success && (result.error as { cause?: { name?: unknown } }).cause?.name === 'LiveSettingBusy') {
      toast({ title: translateSessionMessage('acpNotice.effortBusy') });
      return null;
    }
    const accepted = acceptedValue(result);
    if (accepted !== null) await recordLiveSetting(store, { dimension: 'effort', value: accepted });
    return settleLiveSetting(store, 'acpFailure.changeSetting', result);
  } catch (error: unknown) {
    store._toastError('acpFailure.changeSetting', error);
    return null;
  }
}

/** A custom model's Fast is the session record itself: the model forwarder reads it on the next request, no harness round-trip. */
export async function setCustomFastMode(store: SettingsHost, enabled: boolean): Promise<LiveSettingOutcome> {
  try {
    await rpc.sessions.recordLiveSessionSetting(store.sessionId, { dimension: 'fast', value: enabled });
    return { kind: 'applied', effectiveValue: enabled ? 'on' : 'off' };
  } catch (error: unknown) {
    store._toastError('acpFailure.changeSetting', error);
    return null;
  }
}

export async function setFastMode(store: SettingsHost, enabled: boolean): Promise<LiveSettingOutcome> {
  const session = store._requireSession('acpFailure.changeSetting');
  if (!session) return null;
  try {
    const result = await session.setModelOption('fast', enabled ? 'on' : 'off');
    const accepted = acceptedValue(result);
    if (accepted !== null) await recordLiveSetting(store, { dimension: 'fast', value: accepted === 'on' });
    return settleLiveSetting(store, 'acpFailure.changeSetting', result);
  } catch (error: unknown) {
    store._toastError('acpFailure.changeSetting', error);
    return null;
  }
}
