import type { CustomModelMeta, ModelProtocol } from '@gugu/session-core/models/custom-model'
import { unconfirmedProtocolsOf, type ConnectionModelList, type CustomModelProtocolProbe } from '@gugu/session-core/workspace-server/agent-config'
import { useEffect, useState } from 'react'
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client'
import { Input } from '@renderer/lib/ui/input'
import { Autocomplete, ComboboxBareInput, ComboboxContent, ComboboxEmpty, ComboboxItem, ComboboxList } from '@renderer/lib/ui/combobox'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { errorText } from './subscription-queries'

/**
 * 从哪读模型清单(#2507):表单里还没存的连接给 key 和地址(地址缺席 = 这家的官方地址);已存的连接(「管理模型」)给它的 id,
 * key 由宿主自己解;只填了一个地址、协议没说的(「自定义」)给 `baseUrl` 和 key(新填的,或已存连接的 id),宿主在后台识别协议,一并把识别出的地址带回来。
 * 读一律在宿主进程里做,key 只到那个地址 —— renderer ❌ 自己去 fetch。
 */
export type ConnectionModelSource =
  | { apiKey: string; endpoints: CustomModelMeta['endpoints'] }
  | { connectionId: string; endpoints?: CustomModelMeta['endpoints'] }
  // `modelId`: the model the person named, so the check asks about it rather than the first listed one (gugu-dev#1617).
  | ({ baseUrl: string; modelId?: string } & ({ apiKey: string } | { connectionId: string }))

/**
 * `endpoints`: what the background check found the typed address speaks (only for a `baseUrl` source; may be empty).
 * `undecided`: the protocols the check could not decide, neither taken nor answered no to: it ran out of time, could not
 * reach the address or did not get to ask (gugu-dev#1617).
 * `unconfirmed`: those of them a request was made for and brought no verdict, which the person is told.
 * `reading` with `models`: the address has listed them, and which protocols it speaks is still being asked.
 */
export type ModelList =
  | { kind: 'waiting' }
  | { kind: 'reading'; models?: string[] }
  | { kind: 'listed'; models: string[]; windows?: Record<string, number>; endpoints?: CustomModelMeta['endpoints']; undecided?: ModelProtocol[]; unconfirmed?: ModelProtocol[] }
  | { kind: 'unlisted'; reason: Extract<ConnectionModelList, { kind: 'unlisted' }>['reason']; endpoints?: CustomModelMeta['endpoints']; refused?: CustomModelMeta['endpoints']; undecided?: ModelProtocol[]; unconfirmed?: ModelProtocol[] }
  | { kind: 'failed'; message: string }

/** The background check's answer as the model list a typed address gives. */
export function probeModelList(probe: CustomModelProtocolProbe): ModelList {
  const { models, failures, endpoints } = probe
  const undecided = failures.flatMap(({ step, reason }) => step !== 'models' && reason !== 'refused' && reason !== 'unauthorized' && reason !== 'model-not-found' ? [step] : [])
  const unconfirmed = unconfirmedProtocolsOf(probe)
  const undecidedField = { ...(undecided.length ? { undecided } : {}), ...(unconfirmed.length ? { unconfirmed } : {}) }
  if (models.length) return { kind: 'listed', models, windows: probe.windows ?? {}, endpoints, ...undecidedField }
  if (failures.some(({ reason }) => reason === 'unauthorized')) return { kind: 'unlisted', reason: 'unauthorized', endpoints, refused: probe.refused ?? [], ...undecidedField }
  // The address answered, just without a list (or only that it does not offer the model it was asked about): the person
  // names the model and the check reruns with it on save.
  if (endpoints.length || probe.unserved?.length || failures.some(({ step, reason }) => step === 'models' && reason === 'no-list')) return { kind: 'unlisted', reason: 'no-list', endpoints, ...undecidedField }
  const reason = failures.map(failure => failure.reason).find(reason => reason !== 'no-list' && reason !== 'no-model' && reason !== 'refused' && reason !== 'model-not-found')
  return { kind: 'unlisted', reason: reason ?? 'unreachable', endpoints, ...undecidedField }
}

/**
 * The context windows stated for a connection's models: the newest reading of its list, else what was saved with it.
 * A reading without `windows` (the names listed early, a connection test) says nothing about them.
 */
export function statedWindows(saved: Record<string, number> | undefined, ...lists: (ModelList | undefined)[]): Record<string, number> {
  return lists.reduce((windows, list) => (list?.kind === 'listed' && list.windows) || windows, saved ?? {})
}

/** The models a list names so far: the read's answer, or what the address listed while its protocols are still asked. */
export function listedModels(list: ModelList): string[] {
  return list.kind === 'listed' || list.kind === 'reading' ? list.models ?? [] : []
}

// Typed credentials debounce; saved connections read immediately. An address lists models before its slower probe finishes.
export function useConnectionModelList(machine: string | null, source: ConnectionModelSource | null, listOnly: boolean) {
  const sourceKey = source ? JSON.stringify(source) : ''
  const key = JSON.stringify([machine, sourceKey, listOnly])
  const [read, setRead] = useState<{ key: string; list: ModelList; models: string[] }>()
  useEffect(() => {
    if (!sourceKey) return
    const input = JSON.parse(sourceKey) as ConnectionModelSource
    let cancelled = false
    const publish = (list: ModelList) => {
      if (cancelled) return
      const models = listedModels(list)
      setRead(prior => ({ key, list, models: models.length ? models : prior?.key === key ? prior.models : [] }))
    }
    const delay = 'connectionId' in input && !('baseUrl' in input) ? 0 : 400
    const timer = setTimeout(async () => {
      try {
        const client = await getAgentConfigRuntimeClient(machine)
        if ('baseUrl' in input) {
          let checked = false
          if (!listOnly) {
            void client.detectCustomModelProtocols({ ...input, listOnly: true }).then((listing) => {
              // Keep a successful early list even if the full check finishes without any names.
              if (cancelled || !listing.success || !listing.data.models.length) return
              const { models } = listing.data
              if (!checked) publish({ kind: 'reading', models })
              else setRead(prior => prior?.key === key && !prior.models.length ? { ...prior, models } : prior)
            }, () => {})
          }
          const result = await client.detectCustomModelProtocols(listOnly ? { ...input, listOnly: true } : input)
          checked = true
          publish(result.success ? probeModelList(result.data) : { kind: 'failed', message: errorText(result.error) })
          return
        }
        const result = await client.testCustomModel(input)
        if (cancelled) return
        const list: ModelList = !result.success ? { kind: 'failed', message: errorText(result.error) }
          : result.data.kind === 'listed' && result.data.models.length ? { kind: 'listed', models: result.data.models, windows: result.data.windows ?? {} }
          : { kind: 'unlisted', reason: result.data.kind === 'unlisted' ? result.data.reason : 'no-list' }
        publish(list)
      } catch (error) {
        publish({ kind: 'failed', message: errorText(error) })
      }
    }, delay)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [machine, sourceKey, key, listOnly])
  // Switching source must show reading immediately. Never display models fetched for the previous source.
  if (sourceKey && read?.key === key) return read
  const list: ModelList = { kind: sourceKey ? 'reading' : 'waiting' }
  return { list, models: [] }
}

// #1866 Suggestions may be absent or incomplete. Keep the last list for the same address/key while the user types,
// accept unlisted names unchanged and explain a missing list without blocking the field.
export function ModelNameField({ list, from, value, onChange, placeholder }: {
  list: ModelList
  from: string
  value: string
  onChange: (name: string) => void
  placeholder: string
}) {
  const { translate } = useSessionMessages()
  const [kept, setKept] = useState<{ from: string; models: string[] } | null>(null)
  const listed = listedModels(list)
  if (listed.length && (kept?.from !== from || kept.models !== listed)) setKept({ from, models: listed })
  const models = listed.length ? listed : kept?.from === from ? kept.models : []
  const note = list.kind === 'failed' ? list.message
    : list.kind === 'unlisted' && list.reason === 'no-list' ? translate('subscriptions.connections.modelsUnlisted.no-list')
      : list.kind === 'reading' && !models.length ? translate('subscriptions.connections.modelsReading') : ''
  return (
    <>
      <Autocomplete items={models} value={value} onValueChange={onChange} openOnInputClick>
        <ComboboxBareInput render={<Input data-testid="custom-model-name" required spellCheck={false} autoComplete="off" maxLength={200} placeholder={placeholder} />} />
        {models.length > 0 && <ComboboxContent>
          <ComboboxEmpty>{translate('subscriptions.connections.modelsNoMatch')}</ComboboxEmpty>
          <ComboboxList>
            {(model: string) => <ComboboxItem key={model} value={model} showCheck={false}>{model}</ComboboxItem>}
          </ComboboxList>
        </ComboboxContent>}
      </Autocomplete>
      {note && <span className="gg-model-hint" role="status" data-testid="custom-model-name-note">{note}</span>}
    </>
  )
}
