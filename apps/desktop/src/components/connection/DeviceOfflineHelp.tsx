import { useTranslation } from 'react-i18next'

/** Offline alone does not prove a revoked login: ask to sign in only when the connection reported it. */
export function DeviceOfflineHelp({ name, signIn }: { name: string; signIn?: 'gugu' | 'ssh' }) {
  const { t } = useTranslation('common')
  return <p role="note" data-testid="device-offline-help" className="m-6 max-w-md text-sm text-foreground-muted">
    {t(signIn === 'gugu' ? 'connection.signInOnDevice' : signIn === 'ssh' ? 'connection.signInSsh' : 'connection.checkDevice', { device: name })}
  </p>
}
