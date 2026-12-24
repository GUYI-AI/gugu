import { useCapability } from '@/lib/installationCapabilities'
import { useAgentHarnessIdentity } from '../../hooks/useAgentHarnessIdentity'
import { isAgentType } from '@gugu/core/shared/enums/agentTypeModels'
import type { AgentType } from '@gugu/core/shared/types/chat'
import { messageForUser } from '@/lib/userFacingError';
import { codexStartupKind, isCodexProviderStartupKind } from '@gugu/core/local/codex-startup-failure.mjs';
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import {
  isModelAccessProtocol,
  engineIdForAgentType,
  type AgentModelSelection,
  type ModelAccessProtocol,
} from '@gugu/core/shared/agentModelSelection'
import type { AgentSettingsPaneProps } from './types'
import { agentSettingsPaneClass, asClass } from './agentSettingsStyles'
import {
  platformProtocolForAgentType,
  readAgentModelSelection,
  setAgentModelSelection,
  type AgentModelSelectionOutcome,
  type AgentModelSelectionState,
  type PlatformCatalogModel,
} from '../../lib/agentModelSelection'
import { billingLinksAvailable, GUGU_BILLING_URL } from '../../lib/appLinks'
import { openDashboard } from '../../lib/session/openDashboard'
import { AgentModelPicker } from './AgentModelPicker'
import { Button } from '../ui/Button'
import { agentModelSelection, platformModels, sessionCreateModels } from '../../lib/agentModelReplicas'
import { refreshFailure, useReplica, retryOf } from '../../lib/replica'
import { Unknown } from '../ui/Unknown'
import { useDevicesStore } from '../../store/devicesContext'
import { platform } from '../../platform'
import type { SessionpageSessionCreateModels } from '@gugu/session-core/session-record/contract'
import { assembleComposerModelOptions, composerModelSelection } from '@/session/renderer/features/sessions/session-config/use-composer-model-options'
import { platformOptionId } from '@/session/shared/platform-model-id'
import type { ComposerModelOption } from '@gugu/session-ui/react/components'
import { offeredInModelPicker } from '@/session/shared/core/agents/platform-model'
import { useRetiredAssistant } from '@/lib/retiredAssistant'
import { useAuth } from '@/store/auth'
import { cloudSnapshotOf, useCloudComputer } from '@/lib/cloudComputer'
import { ReadFailedLine } from '@/components/ui/ReadFailedLine'

function selectionValue(selection: AgentModelSelection): string {
  if (selection.source === 'default') return 'default'
  if (selection.source === 'byok') return `byok:${selection.modelId}`
  return `platform:${selection.protocol}:${selection.modelId}`
}

function parseSelection(value: string): AgentModelSelection {
  if (value === 'default') return { source: 'default' }
  if (value.startsWith('byok:')) return { source: 'byok', modelId: value.slice(5) }
  const match = /^platform:([a-z-]+):(.+)$/.exec(value)
  if (match && isModelAccessProtocol(match[1])) {
    return { source: 'platform', protocol: match[1], modelId: match[2] }
  }
  return { source: 'default' }
}

function sameSelection(a: AgentModelSelection, b: AgentModelSelection | null): boolean {
  return b !== null && selectionValue(a) === selectionValue(b)
}

/**
 * 与会话输入框同一张模型菜单；harness保留，只改模型与额度来源。
 * 原有配置保留开通时的选择；自有订阅目录从助理所在设备读取，平台模型另成一组。
 * 所在设备与harness是两个维度，不能把控制端本机订阅当作远端凭据。
 *
 * #5276 这一页在桌面与手机上是**同一条路**:目录问服务端、当前值读云端 `agent_model_selections`、
 * 写走 RPC 投设备命令,再等设备把它落下。❌ 不再经 Electron IPC —— 那条路只有跑 Agent 的那台机器
 * 自己走得通,手机上恒禁用。desired 与 applied 分开显示:设备还没落下就说「待设备生效」,
 * 设备拒了就把原话摆出来,❌ 不把「写进云里了」说成「已生效」。
 */

export function AgentAiModelPane({ agent }: AgentSettingsPaneProps) {
  const { t } = useTranslation('agents')
  const billing = useCapability('billing')
  const { devices } = useDevicesStore()
  const cloudComputer = useCloudComputer()
  // The assistant of the account signed in only (another owner's agent is never it); not read yet = treated as it, the safe side.
  const ownerId = useAuth().user?.id ?? null
  const mine = useRetiredAssistant()
  const maybeAssistant = agent.owner_user_id === ownerId && (mine.state === 'unknown' || (mine.state === 'value' && mine.value.agentId === agent.id))
  const cloudOnly = isAssistantOnCloud(agent, maybeAssistant, devices, cloudComputer)
  // The engine is presence's (@@@agent-engine). Until it arrives nothing is chosen for it: the picker (the one way to
  // pick a model) waits, since a choice under a guessed engine would write the wrong protocol. Retry re-sends the value held.
  const harnessIdentity = useAgentHarnessIdentity(agent.id)
  const engineKnown = harnessIdentity !== 'pending'
  const agentType = isAgentType(harnessIdentity) ? harnessIdentity : null
  const { engine, harness, harnessReading, harnessFailed, harnessUnknown } = useAgentModelHarness(agent, agentType, devices, cloudOnly)
  const protocol: ModelAccessProtocol | null = platformProtocolForAgentType(agentType)
  const { listed, catalogError } = useAgentModelCatalog(protocol)
  const { selection, state, value, saving, error, outcome, canEdit, save } = useAgentModelSelection(agent)

  const lockedSelection = useLockedModelSelection(listed, protocol, state, value)
  const { items, selectedOption } = agentModelPickerItems(harness, cloudOnly, listed, engine, state, value, t)

  const usingPlatform = value?.startsWith('platform:') === true
  const pendingOnDevice = isAgentModelPending(state)

  const { deviceError, outcomeText } = agentModelOutcome(outcome, state, t)

  return (
    <div className={agentSettingsPaneClass(true)}>
      <div className={asClass.aiModelLabel}>{t('settings.model.label')}</div>
      {value === null || listed === null || harnessUnknown || !engineKnown ? <Unknown className="h-9 w-full" /> : <AgentModelPicker items={items} value={selectedOption} disabled={!canEdit} onChange={(optionId) => saveModelPickerChoice(optionId, cloudOnly, protocol, value, save)} />}
      {!usingPlatform && agentModelHarnessNotice(harnessFailed, harnessReading, harness, t)}
      <div className={asClass.aiModelArd} role="status">
        {saving ? t('settings.model.applying') : value === null && selection.state !== 'error' ? <Unknown className="w-48" /> : agentModelStatus({ error, selection, outcomeText, catalogError, agent, state, pendingOnDevice, protocol, value, usingPlatform, t })}
      </div>
      {deviceError && (
        <div className={asClass.aiModelArd} data-testid="agent-model-device-error">{deviceError}</div>
      )}
      {/* 买会员只在网页面板(GUGU_BILLING_URL 抬头写了为什么);点击走 openDashboard,带着这里的登录,与积分面板同一条路。 */}
      {billing && agentModelMembershipNotice(lockedSelection, t)}
      {/* 手机上拿不到活会话的清单,判不出热切还是重开 —— 如实说两种可能,而不是假装知道。 */}
      <div className={asClass.aiModelArd}>{t('settings.model.liveSessionHint')}</div>
      {(error || deviceError) && <Button variant="ghost" size="sm" disabled={!canEdit} onClick={() => { if (value !== null) void save(value) }}>{t('settings.model.retryApply')}</Button>}
    </div>
  )
}

function isAssistantOnCloud(
  agent: AgentSettingsPaneProps['agent'],
  maybeAssistant: boolean,
  devices: ReturnType<typeof useDevicesStore>['devices'],
  cloudComputer: ReturnType<typeof useCloudComputer>,
) {
  return maybeAssistant && Boolean(agent.device_id
    && (devices.some(device => device.device_id === agent.device_id && device.cloud_computer !== undefined)
      || cloudSnapshotOf(cloudComputer)?.deviceId === agent.device_id))
}

function useAgentModelHarness(
  agent: AgentSettingsPaneProps['agent'],
  agentType: AgentType | null,
  devices: ReturnType<typeof useDevicesStore>['devices'],
  cloudOnly: boolean,
) {
  const isLocal = platform.capabilities.agentRuntime && devices.some((device) => device.device_id === agent.device_id && device.is_current_device)
  const engine = agentType ? engineIdForAgentType(agentType) : null
  const harnessReading = useReplica(sessionCreateModels, agent.device_id && engine && !cloudOnly ? [agent.device_id, engine, 'general', null, isLocal ? 'local' : 'machine'] : null)
  const harness: SessionpageSessionCreateModels | null = harnessReading.state === 'value' ? harnessReading.value : null
  // A failed read, or a re-read failing over the harness state still drawn: said with a retry (❌ drawn as current).
  const harnessFailure = refreshFailure(harnessReading)
  const harnessFailed = harnessFailure ? messageForUser(harnessFailure) : ''
  const harnessUnknown = harnessReading.state === 'unknown' && Boolean(agent.device_id && engine && !cloudOnly)
  return { engine, harness, harnessReading, harnessFailed, harnessUnknown }
}

function useAgentModelCatalog(protocol: ModelAccessProtocol | null) {
  // 引擎说不了平台协议就不问目录:问回来也一条都列不出,还会把「目录拉不到」误报成这个 Agent 的问题。
  // Restored from the snapshot (no multipliers or context, the menu's details): unknown here until the read lands.
  const catalogReading = useReplica(platformModels, protocol !== null ? [] : null)
  const catalogFailure = refreshFailure(catalogReading)
  const catalogError = catalogFailure ? messageForUser(catalogFailure) : null
  // The platform models this engine can run: none without a protocol; null while the catalog is not read; a failed read
  // offers none and says why (catalogError).
  const listed = useMemo((): PlatformCatalogModel[] | null => !protocol ? []
    : catalogReading.state === 'value' ? catalogReading.value.filter((model) => model.enabled && model.protocols.includes(protocol))
    : catalogReading.state === 'error' ? [] : null, [protocol, catalogReading])
  return { listed, catalogError }
}

function useAgentModelSelection(agent: AgentSettingsPaneProps['agent']) {
  const selection = useReplica(agentModelSelection, [agent.id])
  const state: AgentModelSelectionState | null = selection.state === 'value' ? selection.value : null
  // 选了、还在等写完的那一项;null = 没在改,显示存着的。
  const [picked, setValue] = useState<string | null>(null)
  const value = picked ?? (state ? selectionValue(state.desired) : null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<AgentModelSelectionOutcome | null>(null)
  const requestEpoch = useRef(0)
  const applying = useRef(false)

  useEffect(() => {
    // 换了一个 Agent:上一个的写入结果作废。
    requestEpoch.current += 1
    applying.current = false
    setSaving(false)
    setValue(null)
    setError(null)
    setOutcome(null)
    return () => { requestEpoch.current += 1 }
  }, [agent.id])

  // 能改的前提:Agent 绑了设备(没有谁能把选择变成事实,RPC 会拒)且当前值已读到。
  const canEdit = Boolean(agent.device_id) && state !== null && !saving
  const save = async (nextValue: string) => {
    if (!canEdit || applying.current) return
    const epoch = requestEpoch.current
    applying.current = true
    setValue(nextValue)
    setSaving(true)
    setError(null)
    setOutcome(null)
    try {
      const selection = parseSelection(nextValue)
      const shown = agentModelSelection.at(agent.id) // bound before the awaits: a switch meanwhile does not receive it
      const result = await setAgentModelSelection(agent.id, selection)
      if (epoch !== requestEpoch.current) return
      setOutcome(result)
      // 写完重读:desired / applied / apply_error 都以云端为准,❌ 不用本地猜一份「应该已经变成这样」。
      const next = await readAgentModelSelection(agent.id)
      if (epoch !== requestEpoch.current) return
      shown.set(next)
      if (result.ok) setValue(null)
    } catch (cause) {
      if (epoch === requestEpoch.current) setError(messageForUser(cause))
    } finally {
      if (epoch === requestEpoch.current) {
        applying.current = false
        setSaving(false)
      }
    }
  }

  return { selection, state, value, saving, error, outcome, canEdit, save }
}

function useLockedModelSelection(
  listed: PlatformCatalogModel[] | null,
  protocol: ModelAccessProtocol | null,
  state: AgentModelSelectionState | null,
  value: string | null,
) {
  // 存着的那一项:它要会员了(会员到期)、或被他在设置「模型」页关掉了,也照列 —— 下拉显示的就是它。
  const savedValue = state ? selectionValue(state.desired) : null
  const platformOptions = useMemo(() => listed === null ? null : listed
    // 与模型下拉同一个判据(#7056):只列点得中、跑得起来的,❌ 列一条选了就被拒的。
    .filter((model) => offeredInModelPicker(model) || `platform:${protocol}:${model.id}` === savedValue)
    .map((model) => ({
      value: `platform:${protocol}:${model.id}`,
      label: model.displayName,
      membersOnly: model.requiresMembership,
    })),
  [listed, protocol, savedValue])
  // 选着的这一项要会员(会员到期):说清楚,给一条去网页续费的路。
  return platformOptions?.find((option) => option.value === value && option.membersOnly) ?? null

}

const originalOption = '__assistant_original_config__'

function ownModelOptions(harness: SessionpageSessionCreateModels | null, cloudOnly: boolean) {
  const ownOptions: Record<string, ComposerModelOption> = {}
  if (!cloudOnly && harness?.harnessState === 'ready') {
    for (const model of harness.models) {
      if (model.source === 'harness') ownOptions[model.id] = { name: model.name,
        ...(model.subscription ? { subscription: true, tag: model.description } : { description: model.description }) }
    }
  }
  return ownOptions
}

function agentModelPickerItems(
  harness: SessionpageSessionCreateModels | null,
  cloudOnly: boolean,
  listed: PlatformCatalogModel[] | null,
  engine: ReturnType<typeof engineIdForAgentType> | null,
  state: AgentModelSelectionState | null,
  value: string | null,
  t: TFunction<'agents'>,
) {
  const ownOptions = ownModelOptions(harness, cloudOnly)
  const options = (listed === null ? null : assembleComposerModelOptions(ownOptions, listed.map((model) => ({
      ...model, creditMultiplier: model.creditMultiplier ?? null, contextWindow: model.contextWindow ?? null,
    })), engine ?? '', undefined, state?.desired.source === 'platform' ? state.desired.modelId : null)) ?? ownOptions
  const current = value === null ? null : parseSelection(value)
  const selectedOption = current === null || current.source === 'default' ? originalOption
    : current.source === 'byok' ? current.modelId : platformOptionId(current.modelId)
  // A saved model its catalog no longer lists: still the selection, named as retired (❌ a raw id drawn as a name).
  if (current !== null && current.source !== 'default' && !options[selectedOption]) {
    options[selectedOption] = { name: t('settings.model.retired', { model: current.modelId }) }
  }
  const items = [...(!cloudOnly || current?.source === 'default' ? [{ id: originalOption, name: t('settings.model.original'), description: t('settings.model.originalSourceNote') }] : []),
    ...Object.entries(options).filter(([id]) => !cloudOnly || id.startsWith('platform:')).map(([id, option]) => ({ id, ...option }))]
  return { selectedOption, items }
}

function isAgentModelPending(state: AgentModelSelectionState | null) {
  return state !== null
    && state.applyError === null
    && !sameSelection(state.desired, state.applied)
    && !(state.applied === null && state.desired.source === 'default')
}

function agentModelOutcome(
  outcome: AgentModelSelectionOutcome | null,
  state: AgentModelSelectionState | null,
  t: TFunction<'agents'>,
) {
  // 设备拒了 ⇒ 原话原样摆出来(behavior:「设备拒了就把原话摆出来」),但原话是**设备说的**,不是文案:
  // 它单独成一段,❌ 不插进翻译词条里(user-copy-leak-check 把「文案里拼 {{error}}」当泄漏;这里两件事分开)。
  const rawDeviceError = outcome !== null && !outcome.ok
    ? outcome.error
    : state?.applyError ?? null
  const deviceError = isCodexProviderStartupKind(codexStartupKind(rawDeviceError)) ? messageForUser(rawDeviceError) : rawDeviceError
  const outcomeText = outcome === null
    ? null
    : outcome.ok
      ? `${t(
        outcome.applied === 'hot'
          ? 'settings.model.appliedHot'
          : outcome.applied === 'reload'
            // #6247 重开后原生会话接没接回来由设备读实际 session id 说;旧设备不带这一格 ⇒ 中性,❌ 猜「续上历史」。
            ? outcome.nativeSession === 'preserved'
              ? 'settings.model.appliedReloadPreserved'
              : outcome.nativeSession === 'replaced'
                ? 'settings.model.appliedReloadReplaced'
                : outcome.nativeSession === 'route-switched'
                  ? 'settings.model.appliedReloadRouteSwitched'
                : 'settings.model.appliedReload'
            : 'settings.model.appliedNextSession',
      )}${outcome.warning ? ` ${outcome.warning}` : ''}`
      : t('settings.model.applyFailed')
  return { deviceError, outcomeText }
}

function saveModelPickerChoice(
  optionId: string,
  cloudOnly: boolean,
  protocol: ModelAccessProtocol | null,
  value: string | null,
  save: (value: string) => Promise<void>,
) {
  const chosen = composerModelSelection(optionId)
  if (cloudOnly && (optionId === originalOption || chosen.source === 'own')) return
  const next = optionId === originalOption ? 'default' : selectionValue(chosen.source === 'own'
    ? { source: 'byok', modelId: chosen.modelId }
    : { source: 'platform', protocol: protocol!, modelId: chosen.modelId })
  if (next !== value) void save(next)
}

function agentModelHarnessNotice(
  harnessFailed: string,
  harnessReading: ReturnType<typeof useAgentModelHarness>['harnessReading'],
  harness: SessionpageSessionCreateModels | null,
  t: TFunction<'agents'>,
) {
  return harnessFailed ? <ReadFailedLine phone={<div className={asClass.aiModelArd} role="status">{harnessFailed} <Button variant="ghost" size="sm" onClick={retryOf(harnessReading)}>{t('settings.model.retryCatalog')}</Button></div>} message={harnessFailed} onRetry={retryOf(harnessReading)} />
    : harness?.harnessState === 'auth-required' ? <div className={asClass.aiModelArd}>{t('settings.model.deviceSubscriptionMissing')}</div> : null
}

function agentModelMembershipNotice(
  lockedSelection: ReturnType<typeof useLockedModelSelection>,
  t: TFunction<'agents'>,
) {
  return lockedSelection && billingLinksAvailable() && (
    <div className={asClass.aiModelArd} data-testid="agent-model-members-only">
      {t('settings.model.membersOnlyHint', { model: lockedSelection.label })}{' '}
      <a href={GUGU_BILLING_URL} target="_blank" rel="noreferrer" className="underline" onClick={(e) => { e.preventDefault(); openDashboard() }}>
        {t('settings.model.membersOnlyAction')}
      </a>
    </div>
  )
}

function agentModelStatus({
  error, selection, outcomeText, catalogError, agent, state, pendingOnDevice, protocol, value, usingPlatform, t,
}: {
  error: string | null
  selection: ReturnType<typeof useAgentModelSelection>['selection']
  outcomeText: string | null
  catalogError: string | null
  agent: AgentSettingsPaneProps['agent']
  state: AgentModelSelectionState | null
  pendingOnDevice: boolean
  protocol: ModelAccessProtocol | null
  value: string | null
  usingPlatform: boolean
  t: TFunction<'agents'>
}) {
  return error
    || (selection.state === 'error' && messageForUser(selection.error))
    || outcomeText
    || catalogError
    || (!agent.device_id && t('settings.model.noDevice'))
    || (state?.applyError && t('settings.model.applyFailed'))
    || (pendingOnDevice && t('settings.model.pendingOnDevice'))
    || (!protocol && t('settings.model.noPlatformForEngine'))
    || (value === 'default' ? t('settings.model.originalSourceNote') : usingPlatform
      // 窗口长度是运营可改的配置,这里拿不到 —— 写死「5 小时」会在改配置后变成假话。
      // 具体数字归积分面板讲,它手上有服务端返回值。
      ? t('settings.model.billed')
      : t('settings.model.own'))
}
