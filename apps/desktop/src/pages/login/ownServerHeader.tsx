// @@@own-server - where the phone's mark goes in a shared page header.
import { ownServer } from '@gugu/core/cloud/ownServer'
import { isValidElement, type ReactNode } from 'react'
import { PhoneOwnServerButton } from './OwnServer'

/** What a shared page header draws for a phone on a self-hosted server: the mark after the back button when the title is
 *  centred, else after the title (the inbox title places its own). `lead` is what the header starts with either way. */
export function ownServerHeader({ mobile, atWindowEdge, centered, title, leading }: { mobile?: boolean; atWindowEdge?: boolean; centered?: boolean; title?: ReactNode; leading?: ReactNode }) {
  if (!mobile || atWindowEdge || !ownServer()) return { lead: leading }
  // Centred: one cell for both, so the mark follows however wide the back button is.
  if (centered) return { data: { 'data-own-server': '' }, lead: <div className="gg-own-lead">{leading}<PhoneOwnServerButton /></div> }
  const placed = isValidElement<object>(title) && 'runningFilter' in title.props
  return { data: { 'data-own-server': '' }, lead: leading, after: placed ? null : <PhoneOwnServerButton /> }
}
