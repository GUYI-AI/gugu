import { useMemo, useState, type ReactNode } from 'react'
import { FilePreviewHost } from './filePreviewHost'
import { cn } from '../../lib/cn'

/** Desktop files occupy the pane, keeping its conversation mounted underneath. Mobile uses the normal file sheet. */
export function PaneFilePreviewHost({ mobile, children }: { mobile: boolean; children: ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  const host = useMemo(() => ({ target, onOpenChange: setOpen, chatNavigation: true }), [target])
  return <FilePreviewHost.Provider value={mobile ? null : host}>
    <div className={cn('min-h-0 min-w-0 flex-1 flex-col', open ? 'hidden' : 'flex')}>
      {children}
    </div>
    {!mobile && <div ref={setTarget} data-testid="pane-file-preview" className={cn('min-h-0 min-w-0 flex-1', !open && 'hidden')} />}
  </FilePreviewHost.Provider>
}
