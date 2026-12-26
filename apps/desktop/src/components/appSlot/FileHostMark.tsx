import { useContactSummaries } from '@/lib/chatSummariesBridge'
import { useTranslation } from 'react-i18next'
import { HostMark } from '@renderer/features/sidebar/remote-host-chip'
import type { FileHost } from '../../lib/fileHost'
import { useAvatarIdentity } from '../../lib/avatarIdentity'
import { useAuth } from '../../store/auth'
import { useDevicesStore } from '../../store/devicesContext'

/** Beside the file's title (owner 10-27): the machine mark tasks use; which machine, the rule and whose setting on hover. */
export function FileHostMark({ host }: { host: FileHost }) {
  const { t } = useTranslation('messaging')
  const { user } = useAuth()
  const { devices } = useDevicesStore()
  // The published contacts carry my name for a person; this mark sits in the session side, which reads no contacts.
  const contacts = useContactSummaries()
  const identity = useAvatarIdentity(host.account)
  const owner = contacts.find((contact) => contact.id === host.account)?.name ?? identity?.display_name ?? host.account.slice(0, 8)
  const mine = host.account === user?.id
  const machine = (mine ? devices.find((device) => device.device_id === host.device)?.label : null) ?? t('fileStoredOn.machineOf', { owner })
  return <HostMark long label={mine ? t('fileStoredOn.mine', { machine }) : t('fileStoredOn.other', { owner })} data-file-host={host.device} />
}
