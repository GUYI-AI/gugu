// @@@own-server - where the phone's mark goes in a shared page header.
import { ownServer } from '@gugu/core/cloud/ownServer'
import { isValidElement, type ReactNode } from 'react'
import { PhoneOwnServerButton } from './OwnServer'

/** What a shared page header adds for a phone on a self-hosted server: after the back button when the title is centred,
 *  else after the title. The inbox title places its own. */
export function ownServerHeader({ mobile, atWindowEdge, centered, title }: { mobile?: boolean; atWindowEdge?: boolean; centered?: boolean; title?: ReactNode }) {
  if (!mobile || atWindowEdge || !ownServer()) return {}
  if (centered) return { data: { 'data-own-server': '' }, before: <PhoneOwnServerButton /> }
  const placed = isValidElement<object>(title) && 'runningFilter' in title.props
  return { data: { 'data-own-server': '' }, after: placed ? null : <PhoneOwnServerButton /> }
}
