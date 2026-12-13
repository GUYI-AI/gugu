import { translateSessionMessage } from '@renderer/localization/locale-store'
import { autoReviewReason } from '@renderer/features/sessions/acp/auto-review-permission-hint'
import { useImperativeHandle, useRef, useState, Fragment, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionpageSessionCreateModels, SessionpageSessionCreateOptions } from '@gugu/session-core/session-record/contract'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { ChevronRight, Cloud, Folder, Monitor, Smartphone } from '@/lib/icons'
import { Button } from '@/components/ui/Button'
import { PhoneComposerControl, PhoneComposerControlRow, PhoneComposerSheet } from '../../mobile/composer/PhoneComposerControls'
import type { ChatComposerProps, ComposerModelOption } from '@gugu/session-ui/react/components'
import { ModelChoices } from './ModelChoices'
import { phoneModelName } from './phone-model-copy'
import { createPermissionModes, harnessBlockReason, harnessUsable, selectHarness, selectedModelName, type CreateSelection } from './create-session-form'
import type { CreateMachine } from './create-target'
import './create-controls-catalog'
import './session-flow-catalog'
import { phoneMenuBar } from '../../mobile/composer/phone-menu-bar'
import { PhoneComposerChoice as Choice } from '../../mobile/composer/PhoneComposerChoice'
import { PhoneThinkingOptions } from '../../mobile/composer/PhoneThinkingOptions'
import { creationThinking } from './creation-thinking'

export type ExistingSessionModel = { options?: Record<string, ComposerModelOption> | null; selected?: string; onPick?: (id: string) => void; onOpen?: () => void; fastModePending?: boolean
  /** Opens the Work sheet at one of its choices, for a typed `/model` or `/effort`. */
  workView?: RefObject<((view: 'model' | 'effort') => void) | null> }
  & Pick<ChatComposerProps, 'effortOptions' | 'selectedEffort' | 'onEffortChange' | 'defaultEffort' | 'fastMode' | 'onFastModeChange'
    | 'permissionModeOptions' | 'detachedPermissionLabel' | 'selectedPermissionMode' | 'onPermissionModeChange'>
type View = 'device' | 'harness' | 'model' | 'effort' | 'permission'
export type CreationConfiguration = {
  options: SessionpageSessionCreateOptions | null; selection: CreateSelection
  onChange: (next: CreateSelection, modelPicked?: boolean) => void
  models: SessionpageSessionCreateModels | null; modelsState: 'idle' | 'loading' | 'ready' | 'failed'
  onOpenModels?: () => void
}

/**
 * The mobile row above the input: a new Agent's place (its folder, which says the computer — the desktop's one picker,
 * owner 12-06) and its agent and model; an existing session's model and device.
 */
export function CreateTarget({ machine, machineLabel: label, busy, configuration, place, existingSession, controlsExtra, scopeChatId, conversationKey }: {
  machine: CreateMachine | undefined
  machineLabel: (device: CreateMachine['device']) => string; busy: boolean
  configuration?: CreationConfiguration; scopeChatId?: string | null
  existingSession?: { agentName: string; model?: ExistingSessionModel }
  controlsExtra?: ReactNode
  conversationKey?: string
  /** A new Agent's place (useNewTaskPlace): the folder it starts in, which decides its computer; `label` names both. */
  place?: { label: string | null; onFolder: () => void; open: boolean; disabled?: boolean }
}) {
  const { t } = useTranslation('mobileCreateControls')
  const { t: tm } = useTranslation('main')
  const { t: tf } = useTranslation('mobileTaskFlow')
  const [view, setView] = useState<View | null>(null)
  const modelButton = useRef<HTMLButtonElement>(null)
  const baseSelectedHarness = configuration?.options?.harnesses.find((h) => h.id === configuration.selection.harness)
  const selectedHarness = baseSelectedHarness && configuration ? { ...baseSelectedHarness, permissionModes: createPermissionModes(baseSelectedHarness, configuration.models, configuration.modelsState, configuration.selection) } : baseSelectedHarness
  const existingModel = existingSession?.model
  const existingPermissions = existingModel?.onPermissionModeChange
    ? Object.entries(existingModel.permissionModeOptions ?? {}) : []
  const modelName = configuration && (selectedModelName(configuration.models, configuration.selection)
    ?? (configuration.modelsState === 'loading' && (!configuration.models || configuration.models.harness !== configuration.selection.harness)
      ? tm('agentWatch.create.modelLoading') : tm('agentWatch.create.modelDefault')))
  const activeModelId = existingSession ? existingModel?.selected : configuration?.selection.model
  const activeModel = existingModel?.options?.[activeModelId ?? '']
  const modelLabel = existingSession ? activeModel?.name : modelName
  const phone = !!machine && isPhoneDevice(machine.device)
  const menu = phoneMenuBar(existingSession ? 'agent' : 'create', {
    work: !existingSession || !!machine || !!existingModel?.options || existingPermissions.length > 0,
    folder: !!place,
  })
  const thinking = existingModel ?? (configuration ? creationThinking(configuration.models, configuration.selection) : null)
  const autoReview = configuration?.models?.autoReview
  const openModels = () => {
    setView('model')
    if (existingSession) existingModel?.onOpen?.()
    else configuration?.onOpenModels?.()
  }
  useImperativeHandle(existingModel?.workView, () => view => {
    if (!Object.keys((view === 'model' ? existingModel?.options : existingModel?.effortOptions) ?? {}).length) setView('device')
    else if (view === 'model') openModels()
    else setView('effort')
  })
  // A new Agent's control names its agent (its computer is in the folder control); an existing session's keeps 「工作」.
  const machineName = machine ? label(machine.device) : tf('noMachine')
  const workLabel = existingSession ? t('modelDevice') : phone ? tf('phoneAgent') : !machine ? t('notSelected') : selectedHarness?.name ?? t('agent')
  const title = view === 'device' || !view
    // The new Agent's sheet holds its agent and its model; 「智能体」 alone repeats its first row (design review 12-06).
    ? existingSession ? t('modelDevice') : t('agentAndModel')
    : t(view === 'harness' ? 'agent' : view)
  const select = (next: CreateSelection, modelPicked?: boolean) => { configuration?.onChange(next, modelPicked); setView('device') }
  const workOpen = view !== null
  const createModel = configuration?.selection.model && modelLabel
  const placePath = place?.label?.includes('/') ? place.label.split(/(?<=[^\s/]\/)/u) : null
  return <>
    <div className="gg-phone-create-controls" data-testid="agent-watch-create-target">
      {place ? <div className="gg-phone-composer-controls gg-phone-create-settings" data-phone-composer-controls="">
        <div className="gg-phone-composer-controls-items">
          <PhoneComposerControl caption={t('workLocation')} label={place.label ?? translateSessionMessage('groupAgent.chooseFolder')} icon={<Folder />} disabled={busy || place.disabled}
            labelContent={placePath?.map((part, index) => <Fragment key={index}>{index > 0 && <wbr />}{part}</Fragment>)}
            menuExpanded={place.open} testId="agent-watch-create-folder" onClick={place.onFolder} />
          <PhoneComposerControl caption={t('agent')} label={createModel ? `${workLabel} · ${createModel}` : workLabel}
            labelContent={createModel ? <>{workLabel} · <span className="gg-phone-create-model-name">{createModel}</span></> : undefined}
            active={workOpen} disabled={busy || !machine} menuExpanded={workOpen} testId="agent-watch-create-model-device"
            onClick={() => setView('device')} />
        </div>
      </div> : <PhoneComposerControlRow conversationKey={conversationKey ?? scopeChatId ?? undefined}>
        {menu.includes('work') && <PhoneComposerControl label={workLabel} icon={existingSession ? <DeviceIcon device={machine?.device} /> : undefined} active={workOpen} disabled={busy}
          menuExpanded={workOpen}
          testId="agent-watch-create-model-device" buttonRef={modelButton} onClick={() => setView('device')} />}
        {controlsExtra}
      </PhoneComposerControlRow>}
    </div>
    {/* New agent choices open full-width sheets; a session's chip keeps the small menu above it. */}
    <PhoneComposerSheet open={workOpen} onClose={() => setView(null)} title={title}
      onBack={workOpen && view !== 'device' ? () => setView('device') : undefined}
      anchor={place ? undefined : modelButton} testId="agent-watch-create-controls-sheet">
      {view === 'device' && <>
        {existingSession && <Summary dimension="machine" title={t('device')} value={machineName} readOnly onClick={() => {}} />}
        {(!phone || existingSession) && <Summary dimension="harness" title={t('agent')} value={existingSession?.agentName ?? selectedHarness?.name ?? tf('noMachine')} readOnly={!!existingSession} disabled={!configuration?.options} onClick={() => setView('harness')} />}
        <Summary dimension="model" title={t('model')} value={phoneModelName(activeModelId ?? '', modelLabel || tm('agentWatch.create.modelDefault'), t)}
          disabled={existingSession ? !Object.keys(existingModel?.options ?? {}).length : !configuration?.options} onClick={openModels} />
        {existingModel && <PhoneThinkingOptions {...existingModel} disabled={busy} onOpenEffort={() => setView('effort')} />}
        {!existingSession && configuration && <PhoneThinkingOptions {...thinking} disabled={busy} onOpenEffort={() => setView('effort')}
          onEffortChange={effort => configuration.onChange({ ...configuration.selection, effort })}
          onFastModeChange={fastMode => configuration.onChange({ ...configuration.selection, fastMode })} />}
        {existingPermissions.length > 0 && <Summary dimension="permission" title={t('permission')}
          value={existingModel?.detachedPermissionLabel?.name ?? existingModel?.permissionModeOptions?.[existingModel.selectedPermissionMode ?? '']?.name ?? t('permission')}
          disabled={busy} onClick={() => setView('permission')} />}
        {!phone && !!selectedHarness?.permissionModes.length && <Summary dimension="permission" title={t('permission')} value={configuration?.selection.permissionMode ? tm(`agentWatch.create.permission.${configuration.selection.permissionMode}.name`) : tm('agentWatch.create.modelDefault')} onClick={() => setView('permission')} />}
      </>}
      {!existingSession && view === 'harness' && configuration?.options && <div role="radiogroup">
        {configuration.options.harnesses.map((one) => { const reason = harnessBlockReason(one); return <Choice key={one.id} id={one.id} dimension="harness" name={one.name}
          selected={configuration.selection.harness === one.id} disabled={!harnessUsable(one)} description={reason ? tm(`agentWatch.create.harnessStatus.${reason}`) : null}
          onClick={() => select(selectHarness(configuration.selection, one.id, configuration.options!))} /> })}
      </div>}
      {view === 'model' && configuration && <ModelChoices sessionOptions={existingModel?.options ?? undefined} models={configuration.models} state={configuration.modelsState} selection={existingSession ? { ...configuration.selection, model: existingModel?.selected ?? null } : configuration.selection}
        harnessName={phone ? tf('phoneAgent') : selectedHarness?.name ?? configuration.selection.harness ?? ''} platformOnly={phone || selectedHarness?.chatAvailable === true && !selectedHarness.watchable}
        onPick={(model) => { if (existingSession) { if (model !== null) existingModel?.onPick?.(model); setView('device') } else select({ ...configuration.selection, model }, true) }} onLeave={() => setView(null)} />}
      {view === 'effort' && thinking && <PhoneThinkingOptions {...thinking} fastMode={undefined} disabled={busy}
        onEffortChange={effort => {
          if (existingSession) existingModel?.onEffortChange?.(effort)
          else if (configuration) configuration.onChange({ ...configuration.selection, effort })
          setView('device')
        }} />}
      {view === 'permission' && existingPermissions.length > 0 ? <div role="radiogroup" aria-label={t('permission')}>
        {existingPermissions.map(([id, option]) => <Choice key={id} id={id} dimension="permission" name={option.name} description={option.disabled ? translateSessionMessage('taskConfig.reviewUnavailable') : option.description}
          selected={existingModel?.selectedPermissionMode === id} disabled={busy || option.disabled}
          onClick={() => { existingModel?.onPermissionModeChange?.(id); setView('device') }} />)}
      </div> : view === 'permission' && configuration && <div role="radiogroup">
        <Choice id="" dimension="permission" name={tm('agentWatch.create.modelDefault')} selected={!configuration.selection.permissionMode} onClick={() => select({ ...configuration.selection, permissionMode: null })} />
        {selectedHarness?.permissionModes.map((mode) => <Choice key={mode} id={mode} dimension="permission" name={tm(`agentWatch.create.permission.${mode}.name`)}
          description={mode === 'ai-review' && autoReview?.disabled ? translateSessionMessage(autoReviewReason(autoReview.reason)) : undefined}
          disabled={mode === 'ai-review' && autoReview?.disabled}
          selected={configuration.selection.permissionMode === mode} onClick={() => select({ ...configuration.selection, permissionMode: mode })} />)}
      </div>}
    </PhoneComposerSheet>
  </>
}

function DeviceIcon({ device }: { device: CreateMachine['device'] | undefined }) {
  if (device && isPhoneDevice(device)) return <Smartphone />
  return device?.cloud_computer ? <Cloud /> : <Monitor />
}

function Summary({ dimension, title, value, disabled, readOnly, onClick }: { dimension: string; title: string; value: string; disabled?: boolean; readOnly?: boolean; onClick: () => void }) {
  if (readOnly) return <div className="gg-phone-composer-choice gg-phone-existing-readonly" data-testid="agent-watch-create-readonly" data-dimension={dimension}>
    <span>{title}</span><span className="gg-phone-composer-summary-value">{value}</span>
  </div>
  return <Button variant="ghost" className="gg-phone-composer-choice" disabled={disabled} data-testid="agent-watch-create-options-drill" data-dimension={dimension} onClick={onClick}>
    <span>{title}</span><span className="gg-phone-composer-choice-description gg-phone-composer-summary-value">{value}</span><ChevronRight />
  </Button>
}
