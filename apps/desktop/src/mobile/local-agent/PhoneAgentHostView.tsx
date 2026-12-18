import '@/i18n/registerSettingsCatalog'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { SettingsGroup, SettingsNote, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { CopyValue } from '@/components/CopyValue'
import '../phone-device/phone-device.css'

interface PhoneAgentHostViewProps {
  setup?: boolean
  summary?: boolean
  enabled: boolean
  ready: boolean
  failed: boolean
  changing: 'stop' | 'restart' | null
  error: string | null
  hostError: string | null
  failure?: { code: string; message: string } | null
  statusText: string
  changeHost: (kind: 'stop' | 'restart') => Promise<void>
  enable: () => void
  unavailable?: boolean
}

/** One existing layout for either native host protocol. */
export function PhoneAgentHostView({ setup, summary, enabled, ready, failed, changing, error, hostError, failure, statusText, changeHost, enable, unavailable }: PhoneAgentHostViewProps) {
  const { t } = useTranslation('settings')
  const problem = failure ? `${failure.message} (${failure.code})` : error ?? hostError
  const note = problem ? <SettingsNote tone="danger" role="alert">{failure
    ? <CopyValue value={problem} message={t('common:agentShare.copied')} feedback="inline" /> : problem}</SettingsNote> : null
  if (summary) return (
    <div className="gg-phone-setup-field gg-phone-setup-host-summary">
      <div className="gg-phone-setup-field-main">
        <span className="gg-phone-setup-field-title">{t('devices.phoneActions.host.title')}</span>
        <span className="gg-phone-capability-status" role="status">{statusText}</span>
      </div>
    </div>
  )

  if (setup) return (
    <div className="gg-phone-setup-field" data-state={ready ? 'granted' : undefined}>
      <div className="gg-phone-setup-field-main">
        <div className="gg-phone-setup-field-copy">
          <span className="gg-phone-setup-field-title">{t('devices.phoneActions.host.title')}</span>
          <span className="gg-phone-setup-field-purpose">{t('devices.phoneActions.host.purpose')}</span>
          {enabled && <span className="gg-phone-host-status" role="status">{statusText}</span>}
        </div>
        <Button size="sm" disabled={!!changing || unavailable} data-testid="phone-setup-enable-host" onClick={() => {
          if (failed) void changeHost('restart')
          else if (enabled) void changeHost('stop')
          else enable()
        }}>{changing ? t('devices.phoneActions.host.changing') : failed ? t('devices.phoneActions.host.restart') : enabled ? t('devices.phoneActions.host.stop') : t('devices.phoneActions.host.enable')}</Button>
      </div>
      {note}
    </div>
  )

  return (
    <SettingsGroup
      className="gg-phone-host-control"
      data-testid="phone-agent-host-settings"
      footer={note}
    >
      <SettingsRow title={t('devices.phoneActions.host.tasks')}
        control={<span className="gg-phone-host-status" data-ready={!!ready && !changing && !error} role="status" data-testid="phone-host-status">{statusText}</span>} />
      <div className="flex flex-col items-stretch">
        {enabled || changing
          ? <Button className="gg-phone-device-action" variant="ghost" size="sm" disabled={!!changing || unavailable} onClick={() => void changeHost('stop')}>{t('devices.phoneActions.host.stopHost')}</Button>
          : <Button className="gg-phone-device-action" variant="ghost" size="sm" disabled={unavailable} onClick={enable}>{t('devices.phoneActions.host.enableHost')}</Button>}
        {failed && <Button className="gg-phone-device-action" variant="ghost" size="sm" disabled={!!changing || unavailable} onClick={() => void changeHost('restart')}>{t('devices.phoneActions.host.restart')}</Button>}
      </div>
    </SettingsGroup>
  )
}
