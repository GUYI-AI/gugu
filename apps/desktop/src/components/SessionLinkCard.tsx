import { useReplica, valueOf } from '../lib/replica'
import { thisDeviceId } from '../store/thisDevice'
import { homeDirectory } from '@renderer/lib/machine-paths'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { identityPlace, identityRows } from '@renderer/features/sidebar/sidebar-identity-place'
import { IdentityRow } from '@renderer/features/sidebar/sidebar-identity-rows'
import { RowHoverCard } from './ui/RowHoverCard'
import type { RowHoverCardController } from './ui/rowHoverCardController'

/** What a session link's card shows, as the account's session directory lists the session (SessionPill). */
export type SessionLinkSubject = {
  id: string
  title: string
  deviceId: string
  deviceLabel: string
  /** Where the session runs, when its machine reports it. */
  workspacePath?: string
  /** Its project's folder, when the workspace is not reported. */
  projectPath?: string
}

/**
 * A session link's hover card: the sidebar session row's identity card (its rows: name, device, folder), read from the
 * session directory the link already resolves through — no host call, no subscription of its own. This computer's
 * folder is shortened to `~` as the sidebar shortens it; another machine's home is not known here, so its folder is
 * shown in full (copied in full either way).
 */
export function SessionLinkCard({ card, rowKey, anchor, session, side }: {
  card: RowHoverCardController
  rowKey: string
  anchor: () => Element | null
  session: SessionLinkSubject
  side?: 'top' | 'right' | 'bottom' | 'left'
}) {
  const { translate } = useSessionMessages()
  const local = valueOf(useReplica(thisDeviceId, [])) === session.deviceId
  const home = valueOf(useReplica(homeDirectory, local ? [] : null)) ?? null
  const place = identityPlace({
    deviceLabel: local ? translate('task.deviceLocal') : session.deviceLabel,
    workspacePath: session.workspacePath,
    projectPath: session.projectPath,
    home: local ? home : null,
  })
  const rows = identityRows(translate, { title: session.title, place })
  return (
    <RowHoverCard card={card} rowKey={rowKey} anchor={anchor} side={side} label={translate('identityCard.dialog', { name: session.title })}
      className="flex w-max max-w-80 flex-col py-1">
      {rows.map((row) => <IdentityRow key={row.key} row={row} />)}
    </RowHoverCard>
  )
}
