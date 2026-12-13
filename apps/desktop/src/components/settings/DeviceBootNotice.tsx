import { useTranslation } from 'react-i18next'
import type { Device } from '@gugu/core/shared/types/chat'
import { followLink } from '@/lib/guguLinks'
import { UI_EVENTS } from '@/lib/uiEvents'
import { deviceSessionsOf, rowOpens, useDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { InlineAction } from './addServer/InlineAction'

// Only name the failed step. The host's diagnostic may include private paths and command output.
function bootStep(operation: string) {
  switch (operation) {
    case 'update-resume': return 'afterUpdate'
    case 'status-recovery': return 'status'
    case 'relay-restore':
    case 'platform-recovery': return 'model'
    case 'inbox-wake':
    case 'deferred-recovery':
    case 'deferred-drain': return 'delivery'
    case 'roster-rehydrate': return 'registration'
  }
}

export function useDeviceBootNotice(device: Device) {
  const { t } = useTranslation('settings')
  const groups = useDeviceSessions(live => {
    const failures = device.capabilities.server_boot_failures
    if (!device.is_online || !failures?.length) return []
    const sessions = new Map(deviceSessionsOf(device, live).sessions.map(row => [row.conversationId, row]))
    const steps = new Map<NonNullable<ReturnType<typeof bootStep>>, Map<string, string>>()
    for (const { operation, taskId } of failures) {
      const step = bootStep(operation)
      if (!step || !taskId) continue
      const session = sessions.get(taskId)
      if (!session?.title.trim() || !rowOpens(session)) continue
      const names = steps.get(step) ?? new Map<string, string>()
      names.set(taskId, session.title)
      steps.set(step, names)
    }
    return Array.from(steps, ([step, names]) => ({ step, names: [...names] }))
  })
  if (!groups.length) return null

  function open(sessionId: string) {
    window.dispatchEvent(new Event(UI_EVENTS.closeSettings))
    followLink({ kind: 'session', sessionId, deviceId: device.device_id })
  }

  return <div role="alert" className="min-w-0 text-[var(--danger-fg)]" data-testid="settings-device-boot-failure">
    {groups.map(({ step, names }) => <div key={step} className="flex flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere]">
      {t(`devices.boot.${step}`)}
      {names.map(([id, name]) => <InlineAction key={id} onClick={() => open(id)}>{t('devices.boot.open', { name })}</InlineAction>)}
    </div>)}
  </div>
}
