import type { ComponentProps } from 'react'
import { useAppActive } from '@/lib/onScreenChat'
import { ChatAreaPanel } from './ChatAreaPanel'

/** The chat page is away while the window is not in front: only this reads window activity, not the shell. */
export function ActiveChatArea(props: ComponentProps<typeof ChatAreaPanel>) {
  return <ChatAreaPanel {...props} away={!useAppActive()} />
}
