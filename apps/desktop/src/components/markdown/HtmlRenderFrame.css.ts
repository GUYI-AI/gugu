import { style } from '@vanilla-extract/css'
import { HTML_RENDER_BUBBLE_WIDTH } from '@gugu/session-chat-ui/html-render'

export const htmlRenderBubble = style({ width: HTML_RENDER_BUBBLE_WIDTH, maxWidth: '100%' })

export const htmlRenderExpanded = style({
  padding: 0,
  // Override the shared dialog's breakpoint size: this figure opens at the window's width.
  selectors: { '&&': { width: 'min(92vw,1100px)', maxWidth: 'none' } },
})
