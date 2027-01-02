import type { LiveWindowAction, LiveWindowSnapshot } from '@/session/renderer/features/live-window/types'
import { useLiveWindowLabels } from '@/session/renderer/features/live-window/desktop-labels'
import { PhoneComposerControl } from '@/mobile/composer/PhoneComposerControls'
import { PhoneCastGlyph } from '@/mobile/composer/PhoneSessionGlyphs'
import { ScrollableChatTitle } from '@/mobile/chat/ScrollableChatTitle'

export function PhoneLiveWindowTitle({ name, scrollable }: { name: string; scrollable?: boolean }) {
  return <span className="gg-aw-title-with-watch"><span className="gg-aw-title-copy">{scrollable ? <ScrollableChatTitle name={name} /> : name}</span></span>
}

/** The source is chosen by the running session. Toggling the picture never starts a remote operation. */
export function PhoneLiveWindowControl({ live }: {
  live: (LiveWindowSnapshot & { dispatch(action: LiveWindowAction): void }) | null
}) {
  const t = useLiveWindowLabels()
  if (!live?.headerSource) return null
  const browser = live.headerSource.kind === 'browser'
  const label = t(!live.connected ? 'disconnected' : live.operating
    ? browser ? 'usingBrowser' : 'usingComputer' : browser ? 'web' : 'computer')
  return <PhoneComposerControl label={label} testId="phone-live-window-toggle" aria-pressed={live.visible}
    data-live-window-toggle="" data-kind={live.headerSource.kind} data-running={live.operating || undefined}
    data-disconnected={!live.connected || undefined} active={live.operating || live.visible}
    icon={<span className="gg-phone-cast"><PhoneCastGlyph /></span>}
    onClick={() => live.dispatch({ type: 'toggle-window' })} />
}
