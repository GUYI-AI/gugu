// Pure values the new-task composer derives from what it has read: no hooks, state, refs or effects.
import { providerTakesMessageStartupInPty } from '@gugu/session-core/agents/plugins';
import {
  autoApproveFromPermissionMode,
  classifyProviderPermissionMode,
  permissionModeFromAutoApprove,
  resolveDeclaredPermissionMode,
  strictestDeclaredPermissionMode,
  type GuguPermissionMode,
  type ProviderPermissionModeMap,
} from '@gugu/session-core/acp/client';
import type { SessionOptionGroup } from '@gugu/session-core/session-record/contract';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { agentAccessMethods, agentSignsInOnly } from '@renderer/features/settings/agents-page/agent-account';
import type { HarnessCatalogState } from '@renderer/lib/stores/use-harness-model-catalog';
import type { SessionTranslate } from '@renderer/localization/use-session-messages';
import {
  agentSupportsAutoApprove,
  agentSupportsPermissionMode,
  type AgentCapabilities,
  type AgentModelsCapability,
  type AgentPayload,
} from '@shared/core/agents/agent-payload';
import { offeredInModelPicker } from '@shared/core/agents/platform-model';
import type { NewSessionMemory } from '@shared/core/app-settings';
import { DEFAULT_FREE_PLATFORM_MODEL, DEFAULT_PLATFORM_MODEL_BY_PROVIDER } from '@shared/core/sessions/new-session-defaults';
import { sessionpageLegFor } from '@shared/core/sessions/provider-selection';
import { UNATTENDED_SESSION_PERMISSION_MODE } from '@shared/core/sessions/unattended-session-autonomy';
import { localizePermissionModeOptions } from '../acp/permission-mode-options';
import type { PlatformModelCatalog } from './platform-model-catalog';
import type { SessionViewLockState } from './session-view-lock';

/**
 * 从这里建,终端腿起不来:首句要终端腿接住一条真的咕咕消息,而它接不住。
 * 派进群里的任务(项目里的新任务):首句是那张 Agent 卡,终端腿要有吃得下消息首句的启动通道
 *    (`providerTakesMessageStartupInPty`,codex 那一格)—— 主进程起 pty 时那道闸问的是同一个函数,
 *    所以框里给得出「终端」的,起得来。
 */
export function terminalLegUnstartableForCreation(input: {
  sessionpage: AgentCapabilities['sessionpage'] | null | undefined;
  prompt: AgentCapabilities['prompt'] | null | undefined;
  dispatchesToChat: boolean;
}): boolean {
  const tui = input.sessionpage?.['tui'];
  if (!tui) return false;
  return input.dispatchesToChat && !providerTakesMessageStartupInPty(input.prompt ?? undefined, tui.messageTransport);
}

/** Resolve the leg for this creation without retiring a still-targeted TUI form. */
export function sessionpageLegForCreation(input: {
  sessionpage: AgentCapabilities['sessionpage'] | null | undefined;
  preferred: 'acp' | 'tui';
  /** `terminalLegUnstartableForCreation` 的答案。 */
  terminalUnstartable: boolean;
}): 'acp' | 'tui' {
  if (input.preferred === 'tui' && input.terminalUnstartable) {
    return sessionpageLegFor(input.sessionpage ?? undefined, 'acp') ?? input.preferred;
  }
  if (input.sessionpage?.[input.preferred] !== undefined) return input.preferred;
  return sessionpageLegFor(input.sessionpage ?? undefined, input.preferred) ?? input.preferred;
}

/**
 * What was last started (provider, model / platform model / effort, permission mode, whether the provider was the
 * person's or the factory guess) — a field of the app setting `newSessionMemory` (main's settings schema), which this
 * box writes when a session starts and main's spawnAgent reads.
 */
export type LastStartedSessionConfiguration = NonNullable<NewSessionMemory['lastStarted']>;

export function resolveInitialModel(
  provider: AgentProviderId | null,
  models: AgentModelsCapability | undefined,
  lastStarted: LastStartedSessionConfiguration | null
): string | null {
  if (!provider || models?.kind !== 'selectable') return null;
  const availableModelIds = Object.keys(models.modelOptions);
  if (
    lastStarted?.provider === provider &&
    lastStarted.model &&
    availableModelIds.includes(lastStarted.model)
  ) {
    return lastStarted.model;
  }
  if (models.defaultModelId && availableModelIds.includes(models.defaultModelId)) {
    return models.defaultModelId;
  }
  return availableModelIds[0] ?? null;
}

/**
 * 下拉里该预选哪个平台模型,null = 预选 harness 自家模型。
 *
 * 优先级:用户在本 composer 上的显式选择 > 上次真的启动过的会话 > agent 级 model_access
 * > 引擎的出厂平台模型 > 凭据兜底(#4956)。第三档是 owner 的定调 —— 「运行模型」面板配的平台模型退位成**默认值**,
 * 不再决定会话是否上平台;所以它只在用户还没表过态时说话。
 *
 * 第四档是 product spec「模型来源与 UI」的默认预选规则:**将要预选的那个自家模型**
 * (恢复记录里的,或 harness 自家现行默认)判得出没有可用凭据时,预选平台目录第一条
 * (目录顺序由服务端 sort_order 决定)—— 把一条没凭据的自家 provider 当默认,是把新用户的
 * 第一次发送直接送进死路。判不出(unknown)一律不动,维持自家默认。
 *
 * 目录里没有的 id 一律当没选中:模型下线或换了 provider 之后,继续显示一个选不动的名字
 * 比回到 harness 更难看懂。
 */
export function resolvePlatformModel(
  catalog: PlatformModelCatalog,
  provider: AgentProviderId | null,
  /** 用户在本次会话里的选择:string = 某个平台模型,null = 明确要 harness,undefined = 还没选过。 */
  override: string | null | undefined,
  lastStarted: LastStartedSessionConfiguration | null,
  /**
   * 将要预选的那个自家模型(恢复记录里的,或 harness 自家现行默认)判得出没有可用凭据。
   * ⚠️ 必传,❌ 不给默认值:给了 `= false`,漏传的新调用点会静默把 #4956 那一档整个关掉,
   *    编译还照过 —— 那正是只有再来一轮真机复现才发现得了的洞。
   */
  harnessDefaultUncredentialed: boolean
): string | null {
  // 只认下拉里列着的(#7056):要会员的、他在设置「模型」页关掉的都不在下拉里 ——
  // 记住的、agent 默认的、凭据兜底的,一律跳过它们,❌ 新用户第一句话就撞上「要会员」。
  const usable = catalog.models.filter(offeredInModelPicker);
  const listed = (modelId: string | null | undefined): string | null =>
    modelId && usable.some((model) => model.id === modelId) ? modelId : null;

  if (override !== undefined) return listed(override);
  if (provider && lastStarted?.provider === provider && lastStarted.platformModel) {
    const remembered = listed(lastStarted.platformModel);
    // 记住的平台模型已从目录下架时**继续往下走**,❌ 不在这里定格成 null:那会跳过下面的
    // 凭据兜底档,把用户重新送回一条判得出无凭据的自家默认 —— 恰是本档要救的那类人。
    if (remembered) return remembered;
  }
  // 用户上次选了自家模型,有凭据或尚不能判定时沿用；无凭据仍走原来的可用性规则。
  if (keepsRememberedHarness(provider, lastStarted, harnessDefaultUncredentialed)) return null;
  const agentDefault = listed(catalog.agentDefault?.modelId);
  if (agentDefault) return agentDefault;
  const providerDefault = listedProviderDefault(provider, listed);
  if (providerDefault) return providerDefault;
  // ⚠️ 这一档刻意**不**给「上次记录里有自家模型」让路:记录写在**会话创建成功**那一刻,
  //    而 #4956 的死法发生在创建之后的第一次模型调用 —— 踩过一次坑的用户记录里躺着的
  //    正是那个死模型,给它让路等于把受害者永远钉在死路上。真正该让路的情形
  //    (恢复的模型有凭据/判不出)由入参本身表达:凭据判读作用于将要预选的那个模型。
  if (harnessDefaultUncredentialed) return usable[0]?.id ?? null;
  return null;
}

function keepsRememberedHarness(
  provider: AgentProviderId | null,
  lastStarted: LastStartedSessionConfiguration | null,
  harnessDefaultUncredentialed: boolean,
): boolean {
  return !!(provider && lastStarted?.provider === provider && lastStarted.model && !lastStarted.platformModel && !harnessDefaultUncredentialed);
}

function listedProviderDefault(
  provider: AgentProviderId | null,
  listed: (modelId: string | null | undefined) => string | null,
): string | null {
  const factoryDefault = listed(provider ? DEFAULT_PLATFORM_MODEL_BY_PROVIDER[provider] : null);
  if (factoryDefault) return factoryDefault;
  if (provider && DEFAULT_PLATFORM_MODEL_BY_PROVIDER[provider]) {
    const freeDefault = listed(DEFAULT_FREE_PLATFORM_MODEL);
    if (freeDefault) return freeDefault;
  }
  return null;
}

/**
 * 平台模型没有 harness model id,但它同样要记住用户选过的档 —— 用平台模型 id 当 key。
 * ❌ 不能省成只按 provider 记:同一引擎下换平台模型,档位不一定还在(见 resolveInitialEffort)。
 */
export function effortKeyOf(provider: string | null, model: string | null, platformModel: string | null): string | null {
  if (!provider) return null;
  if (platformModel) return `${provider}:platform:${platformModel}`;
  return model ? `${provider}:${model}` : null;
}

export function sessionViewLockOf({
  sessionViewOffered,
  remoteGeneralOnly,
  generalOnlyAgent,
  terminalRefusedVersion,
  generalForcedHere,
  generalWired,
}: {
  sessionViewOffered: boolean;
  remoteGeneralOnly: boolean;
  generalOnlyAgent: boolean;
  /** The installed version, when the terminal leg does not support it (`versionRefusedLegs.tui`); else null. */
  terminalRefusedVersion: string | null;
  generalForcedHere: boolean;
  generalWired: boolean;
}): SessionViewLockState | null {
  const sessionViewLock: SessionViewLockState | null = !sessionViewOffered
    ? null
    : remoteGeneralOnly
      // 这台机器没用 SSH 连着。
      ? { view: 'general', reason: 'remote-needs-ssh' }
      : generalOnlyAgent
      ? { view: 'general', reason: 'general-only' }
      : terminalRefusedVersion !== null && generalWired
        ? { view: 'general', reason: 'terminal-unsupported-version', version: terminalRefusedVersion }
      : generalForcedHere
        ? { view: 'general', reason: 'general-required-here' }
        : !generalWired
          ? { view: 'code', reason: 'code-only' }
          : null;
  return sessionViewLock;
}

export function harnessModelUnlockOf({
  harnessSignIn,
  agents,
  providerId,
  agentDisplayName,
  harnessCatalogState,
  translate,
}: {
  harnessSignIn: ((anchor?: HTMLElement) => void) | null;
  agents: AgentPayload[] | undefined;
  providerId: AgentProviderId | null;
  agentDisplayName: string;
  harnessCatalogState: HarnessCatalogState;
  translate: SessionTranslate;
}) {
  // 同一个判据算两次没有意义:能去登录才给入口,不能去就一个字都不画(控件要么真生效要么不渲染)。
  const selectedAgentPayload = agents?.find((agent) => agent.id === providerId);
  // The second line lists the ways in; an engine that only signs in its own CLI has one way, which the label says.
  const accessMethodsLine = agentSignsInOnly(selectedAgentPayload) ? undefined : agentAccessMethods(selectedAgentPayload)
    .map((method) => translate(`harnessCatalog.access.${method}`))
    .join(' / ');
  const harnessModelUnlock = harnessSignIn
    ? {
        // 这三格构成模型清单**里**的一组(组头 + 一条可点的动作),用户点开清单挑模型时才看见。
        // 组头与登录后那一档**是同一个** `ownModelsGroup`(「你的 Codex 模型」)—— 同一档换内容
        // 不换标题,用户才看得出「登录填的就是这一格」。它与「咕咕提供的模型 · 按积分计费」对仗。
        groupLabel: translate('harnessCatalog.ownModelsGroup', { name: agentDisplayName }),
        // #6264 登录过、但登录已失效(凭据还在、真用时被拒):说「重新登录」,❌ 说成从没登录过。
        ...(harnessCatalogState.kind === 'auth-required' && harnessCatalogState.expired
          ? {
              label: translate('harnessCatalog.signInAgain', { name: agentDisplayName }),
              title: translate('harnessCatalog.signInAgainHint', { name: agentDisplayName }),
            }
          : {
              label: translate('harnessCatalog.unlockModels', { name: agentDisplayName }),
              title: translate('harnessCatalog.unlockModelsHint', { name: agentDisplayName }),
            }),
        // Second line: the connection panel's own ways in (none for an engine with a single one).
        ...(accessMethodsLine ? { detail: accessMethodsLine } : {}),
      }
    : null;
  return harnessModelUnlock;
}

export function draftPermissionMode({
  capabilities,
  providerId,
  unattended,
  autoApproveByDefault,
  lastStartedConfiguration,
  permissionModeOverride,
  sessionpageSurface,
}: {
  capabilities: AgentCapabilities | null | undefined;
  providerId: AgentProviderId | null;
  unattended: boolean;
  autoApproveByDefault: boolean;
  lastStartedConfiguration: LastStartedSessionConfiguration | null;
  permissionModeOverride: GuguPermissionMode | null;
  sessionpageSurface: 'acp' | 'tui';
}): { permissionMode: GuguPermissionMode; autoApprove: boolean } {
  const autoApproveSupported = agentSupportsAutoApprove(capabilities);
  const grokStructuralFullAccess = providerId === 'grok';
  // @@@5597-draft-decides — **草稿上显示的档 = 落库的档 = 进程里生效的档**,三者同一个事实。
  //
  // 「已安排」到点自己开的会话没有人守着答权限弹窗,所以那一面的**默认**是完全访问
  // (`UNATTENDED_SESSION_PERMISSION_MODE`,与 agent 自己派活的那两条路同一个常量)。
  // ⚠️ 但那**只是默认**。此前这个决定是在 `buildInitialSession` 里**无条件覆盖**掉
  // `state.permissionMode` 的(#5597):草稿上选了只读,库里写的却是 full-access,于是三家一律
  // 开成最松那档、而且不报错 —— 用户以为自己限制了 agent,实际没有。安全边界上的静默失效。
  // 出处不是判断题:`new-session-page.tsx` 递 `showAutoApproveToggle` 那句注释逐字写着
  // 「The surface only changes where the created session lands; it must **not hide the user's
  //  pre-dispatch permission choice**」—— 覆盖式实现与它自己的声明矛盾。
  // ⇒ 默认值分面给,**选中值一律照选中的走**。
  // ⚠️ 只管**默认值**:「已安排」那一面的主进程校验要求这家**真**支持无人值守,界面得如实说它不行。
  const unattendedDefault = unattended;
  // @@@5597-loosest-default-already-holds — 「**两面的默认都是最松那档**」这件事**已经成立**,
  // 不必也不该在这一行再写一次:
  //   · 无人值守那一面 = `UNATTENDED_SESSION_PERMISSION_MODE`(= `full-access`);
  //   · 会话页 = `permissionModeFromAutoApprove(autoApproveByDefault)`,而那颗设置的**出厂值**
  //     `DEFAULT_SESSION_AUTO_APPROVE` 本来就是 `true` ⇒ 同样落在 `full-access`
  //     (见 `@@@factory-default-autonomy`,owner 2026-08-27 定)。
  // ⚠️ 2026-09-14 有人(我)把这一行硬编码成 `UNATTENDED_SESSION_PERMISSION_MODE`,以为那样才算
  //   "实现" owner 那句「默认都改成最松吧」。**错在两处**:
  //   ① 出厂默认本来就是最松 ⇒ 那一刀对全新 profile **改不出任何新行为**;
  //   ② 它顺手越过了**用户自己关掉的那颗开关** —— 设置页那行「默认自动批准」从此点了没用,
  //      而且在 `@@@factory-default-autonomy` 明令「只能有一处字面量」的地方开了第二处。
  //   ⇒ 要动「出厂默认」就改 `DEFAULT_SESSION_AUTO_APPROVE` 那**一处**,❌ 不要在这里绕过设置。
  const defaultPermissionMode: GuguPermissionMode = unattendedDefault
    ? UNATTENDED_SESSION_PERMISSION_MODE
    : permissionModeFromAutoApprove(autoApproveByDefault);
  // ⚠️ 无人值守那一面**不**继承「上次启动记住的档」:那份记录是会话页那一面的偏好(应用设置 newSessionMemory),
  //    让它决定一个无人值守面的默认值,等于用一次无关的选择改掉这一面的产品默认。
  //    这一面的默认是产品决定,不是偏好;而用户在这张草稿上显式选的档照旧优先于它。
  const rememberedPermissionMode =
    !unattendedDefault &&
    lastStartedConfiguration !== null &&
    lastStartedConfiguration.provider === providerId &&
    lastStartedConfiguration.permissionMode !== undefined
      ? lastStartedConfiguration.permissionMode
      : defaultPermissionMode;
  // 不支持自动批准的 agent 不显示这个选择框(permissionModeOptions 为 null)。底排上没有那颗控件
  // ⇒ 不存在「用户选中的档」这回事 ⇒ 跟默认值(`defaultPermissionMode`)走。
  // ⚠️ ❌ 不许在这里退回硬编码档:#5608 曾把这一支写成恒 'edit',于是 pi 这类「无阶梯但
  //    acp 腿有自治物化」的家默认落 approval-required,每个工具都弹一次 yes 卡
  //    (owner 2026-09-19:「正常 pi 应该是默认是 full access」),而设置开关对它完全失效。
  //    ladder-less 家的「中位档」没有用户可见的入口,硬编码等于替用户做了看不见的选择;
  //    出厂默认才是这一支唯一既有的、用户可改的默认来源。
  const wantedPermissionMode: GuguPermissionMode = grokStructuralFullAccess
    ? 'full-access'
    : autoApproveSupported
    ? (permissionModeOverride ?? rememberedPermissionMode)
    : defaultPermissionMode;
  // 换到一个没有这一档的 agent 时,记住的档落到这家**实际能兑现**的档 —— 否则界面上没有这一档可选,
  // 载荷里却带着它,又成了「显示的和实际跑的不是一回事」。
  // · 档位表**完整**的家(`modesExhaustive`):与终端腿 argv(注册表)同一条规则
  //   (`resolveDeclaredPermissionMode`,不比所选更松、离它最近;#6221)。一档都落不到时,这里挑的只是
  //   **看得见的初始选中项**,取这家最严的一档 —— 用户看得见、可改;真要以它启动也经同一条规则,不会更松。
  // · 其余家保持现状:没有这一档就落回 edit(#6231 逐家实测后再收)。
  const exhaustiveModes = capabilities?.autoApprove.modesExhaustive
    ? capabilities.autoApprove.modes
    : undefined;
  const permissionMode: GuguPermissionMode = grokStructuralFullAccess
    ? wantedPermissionMode
    : exhaustiveModes
      ? (resolveDeclaredPermissionMode(wantedPermissionMode, exhaustiveModes)
        ?? strictestDeclaredPermissionMode(exhaustiveModes)
        ?? wantedPermissionMode)
      : wantedPermissionMode !== 'edit' &&
          wantedPermissionMode !== 'full-access' &&
          !agentSupportsPermissionMode(capabilities, wantedPermissionMode, sessionpageSurface)
        ? 'edit'
        : wantedPermissionMode;
  // 由档位派生,❌ 不另存一份可能与档位矛盾的真值。
  const autoApprove = autoApproveSupported && autoApproveFromPermissionMode(permissionMode);
  return { permissionMode, autoApprove };
}

export function composerPermissionModeOptions({
  state,
  translate,
  selectedAgentName,
  showAutoApproveToggle,
  canToggleAutoApprove,
}: {
  state: { permissionOptions?: SessionOptionGroup | null; permissionModeMap?: ProviderPermissionModeMap };
  translate: SessionTranslate;
  selectedAgentName: string;
  showAutoApproveToggle: boolean;
  canToggleAutoApprove: boolean;
}) {
  // @@@permission-independent-of-chat-ui — 权限选择与 Chat UI 开关是两件事,不该互相牵制。
  // ACP start input carries the same permissionMode intent as TUI. The session runtime translates it
  // to a provider mode before the initial prompt, so visibility does not depend on the Chat UI toggle.
  // @@@permission-three-modes — 与会话 composer 共用同一组档位和文案。这里的 key 就是
  // GuguPermissionMode 本身,❌ 别再用 'ask'/'bypass' 这种只表达二值的别名。
  const canonicalPermissions = state.permissionOptions ? Object.fromEntries(state.permissionOptions.available.map(({ id, ...choice }) => [id, choice])) : null;
  const localizedPermissions = localizePermissionModeOptions(canonicalPermissions, translate, selectedAgentName, state.permissionModeMap);
  const permissionModeOptions = showAutoApproveToggle && canToggleAutoApprove
    ? Object.fromEntries(Object.entries(localizedPermissions ?? {}).map(([id, choice]) => [classifyProviderPermissionMode(id, state.permissionModeMap) ?? id, choice]))
    : null;
  return permissionModeOptions;
}
