import { useMutation } from '@tanstack/react-query'
import type { HarnessConnection } from '@gugu/session-core/workspace-server/agent-config'
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { SettingsNote, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { ConnectionActionError, errorText } from './subscription-queries'

type Source = NonNullable<HarnessConnection['signInSource']>

export function NativeSignInSource({ provider, name, machine, source, ready, busy, onChanged }: {
  provider: string
  name: string
  machine: string | null
  source?: Source
  ready: boolean
  busy: boolean
  onChanged: () => void
}) {
  const { translate } = useSessionMessages()
  const change = useMutation({
    mutationFn: async (next: Source) => {
      if (provider !== 'claude' && provider !== 'antigravity' && provider !== 'codex') return
      const client = await getAgentConfigRuntimeClient(machine)
      const result = await client.setSignInSource({ providerId: provider, source: next })
      if (!result.success) throw new ConnectionActionError(result.error)
      onChanged()
    },
  })
  if (!['claude', 'antigravity', 'codex'].includes(provider)) return null
  const title = translate('subscriptions.connections.source', { agent: name })
  return <SettingsRow title={title}
    description={<>
      {translate('subscriptions.connections.sourceHint')}
      {change.error && <SettingsNote role="alert" tone="danger">{errorText(change.error)}</SettingsNote>}
    </>}
    control={<select aria-label={title} data-testid={`sign-in-source-${provider}`}
      value={source ?? ''} disabled={!ready || busy || change.isPending}
      onChange={event => change.mutate(event.target.value as Source)}>
      {!source && <option value="" disabled>{translate('subscriptions.connections.sourceDefault')}</option>}
      <option value="terminal">{translate('subscriptions.connections.sourceTerminal')}</option>
      <option value="gugu">{translate('subscriptions.connections.sourceGugu')}</option>
    </select>} />
}
