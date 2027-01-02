import { modelMatchesSearch, type ComposerModelOption } from '@gugu/session-ui/react/components'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { guguCatalogReasonKind, guguReasonDetailInText, type SessionpageSessionCreateModels } from '@gugu/session-core/session-record/contract'
import { SearchField } from '@/components/ui/SearchField'
import type { CreateSelection } from './create-session-form'
import { createModelOptions } from './session-model-menu'
import { allGuguHidden } from '../../../shared/create-model-default'
import { PhoneComposerChoice } from '../../mobile/composer/PhoneComposerChoice'
import { ModelMenuFooter } from './ModelMenuFooter'
import { phoneModelDescription, phoneModelName } from './phone-model-copy'
import { composerModelSelection } from '@renderer/features/sessions/session-config/use-composer-model-options'
import { guguReasonText } from '@renderer/features/sessions/gugu-reason'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import './session-flow-catalog'
import './create-controls-catalog'
import './agent-watch.css'

/**
 * Creation and live sessions render the same assembled options; an empty catalog keeps its host-reported reason.
 */
export function ModelChoices({
  models,
  platformOnly = false,
  harnessName,
  state,
  selection,
  onPick,
  onLeave,
  sessionOptions,
  machine,
}: {
  sessionOptions?: Record<string, ComposerModelOption>
  models: SessionpageSessionCreateModels | null
  platformOnly?: boolean
  /** Engine name supplied to the shared model assembly. */
  harnessName: string
  state: 'idle' | 'loading' | 'ready' | 'failed'
  selection: CreateSelection
  onPick: (model: string | null) => void
  /** 底部「管理模型」去设置之前收起这张面板。 */
  onLeave: () => void
  /** The machine these models run on (null = this computer): 「管理模型」 opens its Settings › Models. */
  machine: string | null
}) {
  const { t } = useTranslation('main')
  const { t: controls } = useTranslation('mobileCreateControls')
  const [search, setSearch] = useState('')
  const query = search.trim()
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!query) list.current?.querySelector('[aria-checked="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [query, selection.model, state, models, sessionOptions])
  const ownModelCopy = (id: string, name: string, description?: string) => ({
    name: phoneModelName(id, name, controls),
    description: phoneModelDescription(id, name, description, controls),
  })
  const options = sessionOptions ?? (models ? createModelOptions(models, harnessName) : {})
  const offeredRows = Object.entries(options).filter(([id, option]) => !option.hiddenFromPicker
    && (!platformOnly || composerModelSelection(id).source === 'platform')).map(([id, option]) => ({
      id, ...option, source: composerModelSelection(id).source === 'platform' ? 'gugu' as const : 'harness' as const,
      ...(composerModelSelection(id).source === 'platform' ? {} : ownModelCopy(id, option.name, option.description)),
    }))
  const filteredRows = offeredRows.filter((row) => modelMatchesSearch(search, row))
  const searchField = <div className="gg-aw-model-search"><SearchField value={search}
    placeholder={translateSessionMessage('composer.searchModels')} onValueChange={setSearch}
    clearLabel={translateSessionMessage('composer.clearModelSearch')} onClear={() => setSearch('')} /></div>
  // 组空时写什么:harness 那组按探测状态措辞(状态码 ❌ 不给人看),`unavailable` 再附机器原话;
  // 咕咕那组机器报的是原因码,按界面语言说(老版本机器送来的原文认成「暂时用不了」,❌ 原样写)。
  const harnessEmptyText = (m: SessionpageSessionCreateModels): string => {
    const base = t(`agentWatch.create.modelHarnessState.${m.harnessState}`)
    return m.harnessState === 'unavailable' && m.harnessReason ? `${base}:${m.harnessReason}` : base
  }
  const guguEmptyText = (raw: string | null | undefined): string | null => {
    const kind = guguCatalogReasonKind(raw)
    return kind ? guguReasonText(kind, translateSessionMessage, null, guguReasonDetailInText(raw)) : null
  }
  const groups: Array<{ source?: 'harness' | 'gugu'; reason: string | null }> = sessionOptions ? [{ reason: null }] : models ? [
    { source: 'harness', reason: harnessEmptyText(models) },
    { source: 'gugu', reason: guguEmptyText(models.guguReason) },
  ] : []
  const choice = (id: string | null, name: string, description?: string, source?: 'harness' | 'gugu', disabled = false, rate?: string, tag?: string) => (
    <PhoneComposerChoice key={id ?? '__default__'} id={id ?? ''} dimension="model" name={name}
      description={description} rate={rate} tag={source === 'harness' ? tag : undefined} selected={(selection.model !== null && options[selection.model]?.aliasOf || selection.model) === id} disabled={disabled}
      testId="agent-watch-create-choice" source={source} onClick={() => onPick(id)} />
  )
  return (
    <div className="gg-aw-model-choices">{searchField}
    <div ref={list} className="gg-aw-choice-group" role="radiogroup" data-dimension="model" data-state={sessionOptions ? 'ready' : state}>
      {!sessionOptions && state === 'loading' ? (
        <div className="gg-aw-choice-desc gg-aw-choice-note" data-testid="agent-watch-create-models-note">
          {t('agentWatch.create.modelLoading')}
        </div>
      ) : !sessionOptions && state === 'failed' ? (
        <div className="gg-aw-choice-desc gg-aw-choice-note" data-testid="agent-watch-create-models-note">
          {t('agentWatch.create.modelFailed')}
        </div>
      ) : null}
      {filteredRows.map((m) => choice(m.id, m.name, m.disabledReason, m.source, m.disabled, m.creditRate, m.tag))}
      {!query && groups.filter(({ source }) =>
        (!source || !platformOnly || source === 'gugu')
        && (source !== 'harness' || offeredRows.length === 0)
        && !offeredRows.some((model) => !source || model.source === source)
      ).map(({ source, reason }) => (
        <div key={source ?? 'session'} className="gg-aw-choice-desc gg-aw-choice-note" data-testid="agent-watch-create-models-empty" data-source={source}>
          {source === 'gugu' && models && allGuguHidden(models)
            ? t('agentWatch.create.modelGuguAllHidden')
            : (reason ?? t('agentWatch.create.modelNone'))}
        </div>
      ))}
      {query && (sessionOptions || state === 'ready') && !filteredRows.length && <p role="status" className="gg-aw-choice-note">{translateSessionMessage('composer.noMatchingModels')}</p>}
      {!sessionOptions && models && !query ? (
        <ModelMenuFooter
          lockedModels={models.models.filter((m) => m.source === 'gugu' && m.requires_membership).map((m) => m.name)}
          onLeave={onLeave}
          machine={machine}
        />
      ) : null}
    </div>
    </div>
  )
}
