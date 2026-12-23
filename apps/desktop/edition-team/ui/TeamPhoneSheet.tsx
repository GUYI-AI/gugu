import type { ReactNode } from 'react'
import { Sheet } from '@gugu/edition-api/components/ui/Sheet'
import { PhoneSheetHandle } from '@gugu/edition-api/mobile/PhoneSheetHandle'

/** A phone sheet of the team page: a handle that drags it away and a centered title. Nothing here needs a ✕. */
export function TeamPhoneSheet({ kind, title, busy = false, onClose, children }: {
  kind: 'actions' | 'move' | 'leader'; title: string; busy?: boolean; onClose: () => void; children: ReactNode
}) {
  const close = () => { if (!busy) onClose() }
  return <Sheet ariaLabel={title} onClose={close} mobileFitContent mobileHeight="88dvh" dimNested focusFrame>
    <div className="gg-team-phone-sheet" data-kind={kind}>
      <PhoneSheetHandle onDismiss={close} disabled={busy} />
      <h3>{title}</h3>
      {children}
    </div>
  </Sheet>
}
