import { useTranslation } from 'react-i18next'

/** Offline alone does not prove a revoked login. Keep the migration instruction
 * conditional unless the connection actually reported that sign-in is needed. */
export function DeviceOfflineHelp({ name, signIn }: { name: string; signIn?: 'gugu' | 'ssh' }) {
  const { t } = useTranslation('common')
  return <p role="note" data-testid="device-offline-help" className="m-6 max-w-md text-sm text-foreground-muted">
    {t(signIn === 'gugu' ? 'connection.signInOnDevice' : signIn === 'ssh' ? 'connection.signInSsh' : 'connection.checkDeviceAfterMigration', { device: name })}
  </p>
}
