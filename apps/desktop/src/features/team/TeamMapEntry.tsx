import { lazy, Suspense, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { useBackLayer } from '@/components/ui/sheetStack'
import { TeamDialog } from './TeamPrimitives'
import type { CurrentTeamContext } from './types'
import './teamMapCatalog'

const TeamMapPanel = lazy(() => import('./TeamMapPanel').then(module => ({ default: module.TeamMapPanel })))

export function TeamMapEntry({ context }: { context: CurrentTeamContext }) {
  const { t } = useTranslation('teamMap')
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const close = () => setOpen(false)
  useBackLayer(close, open)
  return <>
    <Button ref={trigger} size="sm" variant="ghost" onClick={() => setOpen(true)}>{t('title')}</Button>
    {open && <TeamDialog title={t('title')} onClose={close} finalFocus={trigger}>
      <Suspense fallback={<p role="status">{t('loading')}</p>}><TeamMapPanel context={context} /></Suspense>
    </TeamDialog>}
  </>
}
