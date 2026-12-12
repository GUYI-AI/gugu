import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SettingsGroup, SettingsNote, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { SettingsSelect } from '@/components/settings/SettingsSelect'
import { ReadingSlot } from '@/components/ui/ReadingSlot'
import { replica, useReplica } from '@/lib/replica'
import { dataClient } from '@/lib/supabase'
import { teamErrorCopy } from './copy'
import { TeamResponseError } from '../../session/shared/team/errors'
import { object } from '../../session/shared/team/readers'

const audiences = { self: 'audienceSelf', admins: 'audienceAdmins', team: 'audienceTeam' } as const
type Audience = keyof typeof audiences
function audience(value: unknown): Audience {
  if (value === 'self' || value === 'admins' || value === 'team') return value
  throw new TeamResponseError('activity_disclosure')
}

const myDisclosure = replica({
  name: 'myTeamActivityDisclosure',
  scope: 'account',
  read: async (_owner, memberId: string) => {
    const { data, error } = await dataClient.rpc('team_activity_page', { p_member_id: memberId, p_limit: 1 })
    if (error) throw error
    return audience(object(data, 'activity page').my_disclosure)
  },
})

export function TeamActivityDisclosure({ memberId }: { memberId: string }) {
  const { t } = useTranslation('team')
  const reading = useReplica(myDisclosure, [memberId])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function save(level: Audience) {
    const entry = myDisclosure.at(memberId)
    setSaving(true)
    setError('')
    try {
      const { data, error } = await dataClient.rpc('team_activity_set_disclosure', { p_level: level })
      if (error) throw error
      const receipt = object(data, 'activity disclosure')
      if (receipt.member_id !== memberId || receipt.activity_disclosure !== level) throw new TeamResponseError('activity_disclosure')
      entry.set(level)
    } catch (cause) {
      setError(teamErrorCopy(cause, t))
      await myDisclosure.refresh(memberId)
    } finally { setSaving(false) }
  }
  return <SettingsGroup presentation="summary">
    <SettingsRow title={t('activityAudience')} description={t('activityAudienceHint')}
      control={<ReadingSlot reading={reading}>{value =>
        <SettingsSelect aria-label={t('activityAudience')} disabled={saving} value={value}
          onChange={event => { void save(audience(event.target.value)) }}>
          {(Object.keys(audiences) as Audience[]).map(level => <option key={level} value={level}>{t(audiences[level])}</option>)}
        </SettingsSelect>}
      </ReadingSlot>} />
    {error && <SettingsNote tone="danger" role="alert">{error}</SettingsNote>}
  </SettingsGroup>
}
