import type { CustomModelMeta, ModelProtocol } from '@gugu/session-core/models/custom-model'
import type { ConnectionModelList, CustomModelProtocolProbe } from '@gugu/session-core/workspace-server/agent-config'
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
 */
export type ModelList =
  | { kind: 'waiting' }
  | { kind: 'reading' }
  | { kind: 'listed'; models: string[]; endpoints?: CustomModelMeta['endpoints']; undecided?: ModelProtocol[] }
  | { kind: 'unlisted'; reason: Extract<ConnectionModelList, { kind: 'unlisted' }>['reason']; endpoints?: CustomModelMeta['endpoints']; refused?: CustomModelMeta['endpoints']; undecided?: ModelProtocol[] }
  | { kind: 'failed'; message: string }

function unlistedProbeReason(failures: CustomModelProtocolProbe['failures']): Extract<ModelList, { kind: 'unlisted' }>['reason'] {
  const failure = failures.find(({ reason }) => reason !== 'no-list' && reason !== 'no-model' && reason !== 'refused' && reason !== 'model-not-found')
  const reason = failure?.reason
  return reason && reason !== 'no-model' && reason !== 'refused' && reason !== 'model-not-found' ? reason : 'unreachable'
}

/** The background check's answer as the model list a typed address gives. */
export function probeModelList(probe: CustomModelProtocolProbe): ModelList {
  const { models, failures } = probe
  const undecided = failures.flatMap(({ step, reason }) => step !== 'models' && reason !== 'refused' && reason !== 'unauthorized' && reason !== 'model-not-found' ? [step] : [])
  const endpoints = probe.endpoints
  const undecidedField = undecided.length ? { undecided } : {}
  if (models.length) return { kind: 'listed', models, endpoints, ...undecidedField }
  if (failures.some(({ reason }) => reason === 'unauthorized')) return { kind: 'unlisted', reason: 'unauthorized', endpoints, refused: probe.refused ?? [], ...undecidedField }
  // The address answered, just without a list (or only that it does not offer the model it was asked about): the person
  // names the model and the check reruns with it on save.
  if (endpoints.length || probe.unserved?.length || failures.some(({ step, reason }) => step === 'models' && reason === 'no-list')) return { kind: 'unlisted', reason: 'no-list', endpoints, ...undecidedField }
  return { kind: 'unlisted', reason: unlistedProbeReason(failures), endpoints, ...undecidedField }
}

/**
 * key / 地址一变就重读(表单里打字时等 400ms 停下再读);已存的连接立刻读。A list read for another source is never returned:
 * from the render the source changes in, the answer is `reading` until the new read lands.
 */
export function useConnectionModelList(
  machine: string | null,
  source: ConnectionModelSource | null,
): ModelList {
  const sourceKey = source ? JSON.stringify(source) : ''
  const [read, setRead] = useState<{ key: string; list: ModelList }>({ key: '', list: { kind: 'waiting' } })
  useEffect(() => {
    if (!sourceKey) return
    const input = JSON.parse(sourceKey) as ConnectionModelSource
    let cancelled = false
    const timer = setTimeout(
      async () => {
        try {
          const client = await getAgentConfigRuntimeClient(machine)
          if ('baseUrl' in input) {
            const result = await client.detectCustomModelProtocols(input)
            if (cancelled) return
            setRead({ key: sourceKey, list: result.success ? probeModelList(result.data) : { kind: 'failed', message: errorText(result.error) } })
            return
          }
          const result = await client.testCustomModel(input)
          if (cancelled) return
          if (!result.success) setRead({ key: sourceKey, list: { kind: 'failed', message: errorText(result.error) } })
          else if (result.data.kind === 'listed' && result.data.models.length > 0)
            setRead({ key: sourceKey, list: { kind: 'listed', models: result.data.models } })
          else setRead({ key: sourceKey, list: { kind: 'unlisted', reason: result.data.kind === 'unlisted' ? result.data.reason : 'no-list' } })
        } catch (error) {
          if (!cancelled) setRead({ key: sourceKey, list: { kind: 'failed', message: errorText(error) } })
        }
      },
      'connectionId' in input && !('baseUrl' in input) ? 0 : 400
    )
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [machine, sourceKey])
  if (!sourceKey) return { kind: 'waiting' }
  return read.key === sourceKey ? read.list : { kind: 'reading' }
}

/**
 * The model name of a connection (gugu-dev#1866): free text, with the models the address lists offered as candidates.
 * A name the address does not list is typed as is; a reading that found no list says why under the field, never blocks it.
 * `from` names the address and key the list was read for: re-reading while the person types a name keeps the last list.
 */
export function ModelNameField({ list, from, value, onChange, placeholder }: {
  /** From `useConnectionModelList` (or the person's own test of the same source). */
  list: ModelList
  from: string
  value: string
  onChange: (name: string) => void
  placeholder: string
}) {
  const { translate } = useSessionMessages()
  const [kept, setKept] = useState<{ from: string; models: string[] } | null>(null)
  if (list.kind === 'listed' && (kept?.from !== from || kept.models !== list.models)) setKept({ from, models: list.models })
  const models = list.kind === 'listed' ? list.models : kept?.from === from ? kept.models : []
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
