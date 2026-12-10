import type { ComponentProps, ReactNode } from 'react'
import { Button } from '@session-ui/react/primitives/button'
import { attachButtonRound } from './chat-composer.css'

export type ComposerToolbarButtonProps = Pick<ComponentProps<typeof Button>, 'disabled' | 'onPointerDown' | 'onMouseDown' | 'onClick'> & { 'aria-label': string; children: ReactNode }

/** Attachment and microphone share their host's control, including icon size and color. */
export function ComposerToolbarButton(props: ComposerToolbarButtonProps) {
  return <Button variant="ghost" size="base" icon className={attachButtonRound} {...props} />
}
