import { useTranslation } from 'react-i18next'
import { CN_BUILD } from '@gugu/core/shared/region'
import { useBlockList } from '@/lib/safety'
import { SettingsGroup, SettingsRow } from '../settings/SettingsPrimitives'
import { Avatar } from '../Avatar'
import { Button } from '../ui/Button'
import { ProfileCardAction } from '../contacts/ProfileCardAction'
import { ActionButton } from '../contactsDetailControls'
import { DetailsTile } from '../details/DetailsParts'
import { useSafetyActions, useUnblock } from './useSafety'

type About = { person: { id: string; name: string }; isAgent: boolean }

/** A profile card's buttons, in its own row of actions. */
export function ProfileSafetyActions({ person, isAgent, stacked }: About & { stacked?: boolean }) {
  return <>{useSafetyActions(person, isAgent).map(one => <ProfileCardAction key={one.key} stacked={stacked} icon={one.icon} label={one.label}
    testId={`safety-${one.key}`} onClick={one.onClick} />)}</>
}

/** The member card's: offered about anyone but myself and my own agents. */
export function MemberSafetyActions({ member, userId, bot }: {
  member: { id: string; displayName: string; type: string; ownerUserId?: string | null; removedAt?: string | null }
  userId: string | undefined
  bot: boolean
}) {
  const isAgent = member.type === 'agent'
  if (!CN_BUILD || bot || member.removedAt || member.id === userId || (isAgent && member.ownerUserId === userId)) return null
  return <ProfileSafetyActions stacked person={{ id: member.id, name: member.displayName }} isAgent={isAgent} />
}

/** A contact's page: buttons beside 「发消息」 on the desktop, tiles under it on the phone. */
export function ContactSafetyActions({ person, isAgent, phone }: About & { phone: boolean }) {
  const actions = useSafetyActions(person, isAgent)
  if (phone) return <div className="grid w-full auto-cols-fr grid-flow-col gap-2">{actions.map(one =>
    <DetailsTile key={one.key} icon={<one.icon size={15} />} label={one.label} testId={`safety-${one.key}`} onClick={one.onClick} />)}</div>
  return <>{actions.map(one => <ActionButton key={one.key} icon={<one.icon size={15} />} label={one.label} testId={`safety-${one.key}`} onClick={one.onClick} />)}</>
}

/** Settings → Account: a block ends the friendship, so someone with no shared group can only be unblocked from here. */
export function BlockList() {
  const { t } = useTranslation('messaging')
  const people = useBlockList()?.people ?? []
  const lift = useUnblock()
  if (!people.length) return null
  return <SettingsGroup title={t('safety.blocklist')}>
    {people.map(one => <SettingsRow key={one.id}
      title={<span className="flex items-center gap-2"><Avatar name={one.name} avatarUrl={one.avatar} seed={one.id} isAgent={false} size="sm" />{one.name}</span>}
      control={<Button variant="ghost" size="sm" onClick={() => lift(one.id)}>{t('safety.unblock')}</Button>} />)}
  </SettingsGroup>
}
