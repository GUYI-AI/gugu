import type { ReactNode } from 'react'
import type { LibraryMcpServer } from '@shared/mcp-library'

export function connectorTarget(server: Pick<LibraryMcpServer, 'url' | 'command' | 'args'>): string {
  return server.url ?? [server.command, ...(server.args ?? [])].filter(Boolean).join(' ')
}

export type InstalledSection = 'agents' | 'apps' | 'connectors' | 'skills'
export type InstalledItem = {
  id: string
  name: string
  version?: string | null
  /** What the search reads besides the name: a text's whole body, of which the row shows one line at most. */
  searchText?: string
  icon: (size: number) => ReactNode
  /** A heading the list groups rows under, in the order they come (one per folder for folder installations). */
  group?: string
  open?: () => void
  enabled?: boolean
  setEnabled?: (value: boolean) => void | Promise<void>
  /** Said where the switch would be, when the switch is not the person's to flip. */
  offNote?: { label: string; message: string }
  update?: () => void | Promise<void | boolean>
  /** Like `update`: false when it did not happen, so a bulk removal keeps the row selected. */
  remove?: () => void | Promise<void | boolean>
  /** What the row's button says when `update` does more than update. */
  updateLabel?: string
  updateVersion?: string
  updateError?: string
  busyLabel?: string
  busy?: boolean
}
