import { translateSessionMessage } from '@renderer/localization/locale-store'
import { autoReviewReason } from '@renderer/features/sessions/acp/auto-review-permission-hint'
import { useRef, useState, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionpageSessionCreateModels, SessionpageSessionCreateOptions } from '@gugu/session-core/session-record/contract'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { ChevronRight, Cloud, Folder, Monitor, Smartphone, Sparkles } from '@/lib/icons'
import { useReplica } from '@/lib/replica'
import { creationSkills } from './create-skills-read'
import { Button } from '@/components/ui/Button'
import { PhoneComposerControl, PhoneComposerControlRow, PhoneComposerSheet } from '../../mobile/composer/PhoneComposerControls'
import { CreateSkillSearch, CreateSkillsList } from './CreateSkills'
import type { CreationSkill } from './create-skills'
import type { ChatComposerProps, ComposerModelOption } from '@gugu/session-ui/react/components'
import { ModelChoices } from './CreateOptionsPill'
import { phoneModelName } from './phone-model-copy'
import { createPermissionModes, harnessBlockReason, harnessUsable, selectHarness, selectedModelName, type CreateSelection } from './create-session-form'
import type { CreateMachine } from './create-target'
import './create-controls-catalog'
import './session-flow-catalog'
import { phoneMenuBar } from '../../mobile/composer/phone-menu-bar'
import { PhoneComposerChoice as Choice } from '../../mobile/composer/PhoneComposerChoice'
import { PhoneThinkingOptions } from '../../mobile/composer/PhoneThinkingOptions'
import { creationThinking } from './creation-thinking'

export type ExistingSessionModel = { options?: Record<string, ComposerModelOption> | null; selected?: string; onPick?: (id: string) => void; onOpen?: () => void; fastModePending?: boolean }
  & Pick<ChatComposerProps, 'effortOptions' | 'selectedEffort' | 'onEffortChange' | 'defaultEffort' | 'fastMode' | 'onFastModeChange'
    | 'permissionModeOptions' | 'selectedPermissionMode' | 'onPermissionModeChange'>
type View = 'device' | 'harness' | 'model' | 'effort' | 'permission' | 'skills'
export type CreationConfiguration = {
  options: SessionpageSessionCreateOptions | null; selection: CreateSelection
  onChange: (next: CreateSelection, modelPicked?: boolean) => void
  models: SessionpageSessionCreateModels | null; modelsState: 'idle' | 'loading' | 'ready' | 'failed'
  onOpenModels?: () => void
  /** An existing session's skills (its row has a skills control; a new Agent's has none, as on the desktop). */
  skills?: readonly CreationSkill[]; onSkills?: (skills: CreationSkill[]) => void
}

/**
 * The mobile row above the input: a new Agent's place (its folder, which says the computer — the desktop's one picker,
 * owner 12-06) and its agent and model; an existing session's model and device, and its skills.
 */
export function CreateTarget({ machine, machineLabel: label, busy, configuration, place, existingSession, controlsExtra, scopeChatId, conversationKey }: {
  machine: CreateMachine | undefined
  machineLabel: (device: CreateMachine['device']) => string; busy: boolean
  configuration?: CreationConfiguration; scopeChatId?: string | null
  existingSession?: { agentName: string; model?: ExistingSessionModel }
  controlsExtra?: ReactNode
  conversationKey?: string
  /** A new Agent's place (useNewTaskPlace): the folder it starts in, which decides its computer; `label` names both. */
  place?: { label: string | null; onFolder: (anchor: RefObject<HTMLButtonElement | null>) => void; open: boolean; disabled?: boolean; buttonRef?: RefObject<HTMLButtonElement | null> }
}) {
  const { t } = useTranslation('mobileCreateControls')
  const { t: tm } = useTranslation('main')
  const { t: tf } = useTranslation('mobileTaskFlow')
  const [view, setView] = useState<View | null>(null)
  const [search, setSearch] = useState('')
  const modelButton = useRef<HTMLButtonElement>(null)
  const folderButton = useRef<HTMLButtonElement>(null)
  const skillsButton = useRef<HTMLButtonElement>(null)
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
  const modelLabel = existingSession ? activeModel?.shortName ?? activeModel?.name : modelName
  const phone = !!machine && isPhoneDevice(machine.device)
  const menu = phoneMenuBar(existingSession ? 'agent' : 'create', {
    work: !existingSession || !!machine || !!existingModel?.options || existingPermissions.length > 0,
    folder: !!place,
    skills: !!machine && !phone && !!configuration?.selection.harness,
  })
  const skillCatalog = useReplica(creationSkills, view === 'skills' && machine && !phone && configuration?.selection.harness
    ? [machine.device.device_id, configuration.selection.harness, machine.localProjectId] : null)
  const skillCount = skillCatalog.state === 'value' ? skillCatalog.value.skills.length : null
  const thinking = existingModel ?? (configuration ? creationThinking(configuration.models, configuration.selection) : null)
  const autoReview = configuration?.models?.autoReview
  // A new Agent's control names its agent (its computer is in the folder control); an existing session's keeps 「工作」.
  const machineName = machine ? label(machine.device) : tf('noMachine')
  const workLabel = existingSession ? t('modelDevice') : phone ? tf('phoneAgent') : !machine ? t('notSelected') : selectedHarness?.name ?? t('agent')
  const title = view === 'device' || !view
    // The new Agent's sheet holds its agent and its model; 「智能体」 alone repeats its first row (design review 12-06).
    ? existingSession ? t('modelDevice') : t('agentAndModel')
    : t(view === 'harness' ? 'agent' : view)
  const select = (next: CreateSelection, modelPicked?: boolean) => { configuration?.onChange(next, modelPicked); setView('device') }
  const workOpen = view !== null && view !== 'skills'
  const panelAnchor = view === 'skills' ? skillsButton : modelButton
  return <>
    <div className="gg-phone-create-controls" data-testid="agent-watch-create-target">
      {place ? <div className="gg-phone-composer-controls gg-phone-create-settings" data-phone-composer-controls="">
        <div className="gg-phone-composer-controls-items">
          <PhoneComposerControl caption={t('workLocation')} label={place.label ?? translateSessionMessage('groupAgent.chooseFolder')} icon={<Folder />} disabled={busy || place.disabled}
            menuExpanded={place.open} testId="agent-watch-create-folder" buttonRef={place.buttonRef ?? folderButton}
            onClick={() => place.onFolder(place.buttonRef ?? folderButton)} />
          <PhoneComposerControl caption={t('agentAndModel')} label={configuration?.selection.model && modelLabel ? `${workLabel} · ${modelLabel}` : workLabel}
            active={workOpen} disabled={busy || !machine} menuExpanded={workOpen} testId="agent-watch-create-model-device"
            buttonRef={modelButton} onClick={() => setView('device')} />
        </div>
      </div> : <PhoneComposerControlRow conversationKey={conversationKey ?? scopeChatId ?? undefined}>
        {menu.includes('work') && <PhoneComposerControl label={workLabel} icon={existingSession ? <DeviceIcon device={machine?.device} /> : undefined} active={workOpen} disabled={busy}
          menuExpanded={workOpen}
          testId="agent-watch-create-model-device" buttonRef={modelButton} onClick={() => setView('device')} />}
        {menu.includes('skills') && <PhoneComposerControl label={t('skills')} icon={<Sparkles />} active={view === 'skills'} disabled={busy || !machine?.available}
          menuExpanded={view === 'skills'}
          testId="agent-watch-create-skills" buttonRef={skillsButton} onClick={() => { setSearch(''); setView('skills') }} />}
        {controlsExtra}
      </PhoneComposerControlRow>}
    </div>
    <PhoneComposerSheet open={view !== null && !(phone && view === 'skills' && !existingSession)} onClose={() => setView(null)} title={title} titleCount={view === 'skills' ? skillCount ?? undefined : undefined}
      onBack={workOpen && view !== 'device' ? () => setView('device') : undefined}
      anchor={panelAnchor} testId="agent-watch-create-controls-sheet"
      footer={view === 'skills' && skillCount !== null && skillCount > 0 ? <CreateSkillSearch search={search} onSearch={setSearch} /> : undefined}>
      {view === 'device' && <>
        {existingSession && <Summary dimension="machine" title={t('device')} value={machineName} readOnly onClick={() => {}} />}
        {(!phone || existingSession) && <Summary dimension="harness" title={t('agent')} value={existingSession?.agentName ?? selectedHarness?.name ?? tf('noMachine')} readOnly={!!existingSession} disabled={!configuration?.options} onClick={() => setView('harness')} />}
        <Summary dimension="model" title={t('model')} value={phoneModelName(activeModelId ?? '', modelLabel || tm('agentWatch.create.modelDefault'), t)}
          disabled={existingSession ? !Object.keys(existingModel?.options ?? {}).length : !configuration?.options} onClick={() => {
            setView('model')
            if (existingSession) existingModel?.onOpen?.()
            else configuration?.onOpenModels?.()
          }} />
        {existingModel && <PhoneThinkingOptions {...existingModel} disabled={busy} onOpenEffort={() => setView('effort')} />}
        {!existingSession && configuration && <PhoneThinkingOptions {...thinking} disabled={busy} onOpenEffort={() => setView('effort')}
          onEffortChange={effort => configuration.onChange({ ...configuration.selection, effort })}
          onFastModeChange={fastMode => configuration.onChange({ ...configuration.selection, fastMode })} />}
        {existingPermissions.length > 0 && <Summary dimension="permission" title={t('permission')}
          value={existingModel?.permissionModeOptions?.[existingModel.selectedPermissionMode ?? '']?.name ?? t('permission')}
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
      {view === 'skills' && <CreateSkillsList deviceId={machine?.device.device_id ?? null} deviceLabel={machine ? label(machine.device) : undefined} deviceVersion={machine?.device.capabilities.app_version} phone={phone} harness={configuration?.selection.harness ?? null} projectId={machine?.localProjectId ?? null} search={search}
        selected={configuration?.skills ?? []} onChange={(skills) => { configuration?.onSkills?.(skills); setView(null) }} />}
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
