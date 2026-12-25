import { CN_BUILD } from '@gugu/core/shared/region'
import { ProfileCardAction } from '../contacts/ProfileCardAction'
import { ActionButton } from '../contactsDetailControls'
import { DetailsTile } from '../details/DetailsParts'
import { useReportAction } from './useSafety'

type About = { person: { id: string; name: string }; isAgent: boolean }

/** A profile card's button, in its own row of actions. */
export function ProfileSafetyActions({ person, isAgent, stacked }: About & { stacked?: boolean }) {
  const report = useReportAction(person, isAgent)
  return <ProfileCardAction stacked={stacked} icon={report.icon} label={report.label} testId={`safety-${report.key}`} onClick={report.onClick} />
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

/** A contact's page: a button beside 「发消息」 on the desktop, a tile under it on the phone. */
export function ContactSafetyActions({ person, isAgent, phone }: About & { phone: boolean }) {
  const report = useReportAction(person, isAgent)
  if (phone) return <div className="grid w-full auto-cols-fr grid-flow-col gap-2">
    <DetailsTile icon={<report.icon size={15} />} label={report.label} testId={`safety-${report.key}`} onClick={report.onClick} />
  </div>
  return <ActionButton icon={<report.icon size={15} />} label={report.label} testId={`safety-${report.key}`} onClick={report.onClick} />
}
