import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Avatar } from '../Avatar'
import { Button } from '../ui/Button'
import { SettingsGroup, SettingsRow } from '../settings/SettingsPrimitives'
import { useToast } from '../toastContext'
import { useReplica, valueOf } from '@/lib/replica'
import { messageForUser } from '@/lib/userFacingError'
import { myBlocks, setBlocked } from '@/lib/safety/safety'
import '@/i18n/registerSafetyCatalog'

/** Everyone I blocked, to take back; no group while there is nobody. */
export function BlockedSettings({ ownerId }: { ownerId: string }) {
  const { t } = useTranslation('safety')
  const { toast } = useToast()
  const blocks = valueOf(useReplica(myBlocks, [])) ?? []
  const [busy, setBusy] = useState<string | null>(null)
  if (!blocks.length) return null
  const unblock = async (id: string) => {
    setBusy(id)
    try { await setBlocked(ownerId, id, false) } catch (error) { toast(messageForUser(error), 'error') }
    setBusy(null)
  }
  return (
    <SettingsGroup title={t('blockList')} presentation="navigation" data-testid="settings-blocked">
      {blocks.map((block) => (
        <SettingsRow key={block.user_id} title={block.display_name}
          leading={<Avatar name={block.display_name} avatarUrl={block.avatar} seed={block.user_id} size="sm" />}
          control={<Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => { void unblock(block.user_id) }}>{t('unblock')}</Button>} />
      ))}
    </SettingsGroup>
  )
}
