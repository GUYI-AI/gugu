import { useTranslation } from 'react-i18next'

/** Offline alone does not prove a revoked login. Keep the migration instruction
 * conditional unless the connection actually reported that sign-in is needed. */
export function DeviceOfflineHelp({ name, signedOut = false }: { name: string; signedOut?: boolean }) {
  const { t } = useTranslation('common')
  return <p role="note" data-testid="device-offline-help" className="m-6 max-w-md text-sm text-foreground-muted">
    {t(signedOut ? 'connection.signInOnDevice' : 'connection.checkDeviceAfterMigration', { device: name })}
  </p>
}
