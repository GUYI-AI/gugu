import type { ReactNode } from 'react'

export type InstalledSection = 'agents' | 'apps' | 'connectors' | 'skills'
export type InstalledItem = {
  id: string
  name: string
  version?: string | null
  icon: (size: number) => ReactNode
  /** A heading the list groups rows under, in the order they come (the read-only project view: one per folder). */
  group?: string
  open?: () => void
  enabled?: boolean
  setEnabled?: (value: boolean) => void | Promise<void>
  update?: () => void | Promise<void | boolean>
  remove?: () => void | Promise<void>
  updateVersion?: string
  updateError?: string
  busyLabel?: string
  busy?: boolean
}
