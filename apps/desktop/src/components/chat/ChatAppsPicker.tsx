import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import type { ComponentProps, RefObject } from 'react'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { useTranslation } from 'react-i18next'
import { LayoutGrid, X } from '@/lib/icons'
import { useInstalledApps, type InstalledApps, type RailApp } from '../../session/renderer/features/apps/installed-apps'
import { ReadingSlot } from '../ui/ReadingSlot'
import { RailAppIcon } from '../RailAppIcon'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { Popover } from '../ui/Popover'
import { Sheet } from '../ui/Sheet'
import { menuButtonRowClassName, menuRowLabelClassName, menuSurfaceClassName } from '../ui/Menu'
import { HERE_HOST } from '../appSlot/hereHost'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import './phone-details.css'

/** The one Apps button of a chat's or a task's header (`size`/`labeled` follow the header's density). */
export function AppsButton({ labeled, ...props }: Omit<ComponentProps<typeof Button>, 'children'> & { labeled?: boolean }) {
  const { t } = useTranslation('messaging')
  return <Button variant="ghost" data-testid={AUTOMATION_TEST_IDS.chatHeaderAppsButton} aria-label={t('header.apps')} title={t('header.apps')} {...props}><LayoutGrid />{labeled && t('header.apps')}</Button>
}

/** The Apps a chat or a task can open, one picker for both; where a picked App opens is the caller's (`onOpen`): beside the chat, or a tab of the task. */
export function ChatAppsPicker({ chatId, onOpen, mobile, anchor, onClose }: {
  chatId: string | null
  onOpen: (app: RailApp) => void
  mobile?: boolean
  anchor: RefObject<HTMLButtonElement | null>
  onClose: () => void
}) {
  const { t } = useTranslation('messaging')
  const installed = useInstalledApps(HERE_HOST)
  const body = (
    <div data-testid={AUTOMATION_TEST_IDS.chatAppsPicker} className={mobile ? 'gg-room-apps' : undefined}>
      {mobile ? <PhoneBottomSheetHeader title={t('header.apps')} closeLabel={t('common.close')} onClose={onClose} /> : <div className="flex items-center justify-between gap-2 px-3 pb-2">
        <h2 className="flex-1 text-[length:var(--font-body)] font-medium">{t('header.apps')}</h2>
        <IconButton size="sm" aria-label={t('common.close')} onClick={onClose}><X /></IconButton>
      </div>}
      {!HERE_HOST ? <p className="px-3 py-3 text-[length:var(--font-caption)] text-[var(--text-secondary)]">{t('header.noApps')}</p>
        : <ReadingSlot reading={installed} placeholder="m-2 w-32">{(value) => <ChatAppRows chatId={chatId} installed={value} onOpen={onOpen} onClose={onClose} />}</ReadingSlot>}
    </div>
  )
  return mobile ? <Sheet onClose={onClose} finalFocus={anchor} focusFrame mobileFitContent testId="chat-apps-phone-sheet" ariaLabel={t('header.apps')}>{body}</Sheet> : (
    <Popover.Portal><Popover.Positioner anchor={anchor} side="bottom" align="end" sideOffset={4} collisionPadding={8}>
      <Popover.Popup aria-label={t('header.apps')} finalFocus={anchor} className={`${menuSurfaceClassName} w-max min-w-40 max-w-[min(calc(var(--spacing)*80),calc(100vw-var(--spacing)*4))]`}>{body}</Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  )
}

function ChatAppRows({ chatId, installed, onOpen, onClose }: { chatId: string | null; installed: InstalledApps; onOpen: (app: RailApp) => void; onClose: () => void }) {
  const { t } = useTranslation('messaging')
  // A task has no chat folder (`chatId` null): only Apps with a page of their own.
  const apps = installed.appsIn(chatId ? 'chat' : 'page')
  return (
    <>
      {apps.map((app) => (
        <ButtonPrimitive key={app.extensionId} data-app-id={app.extensionId} className={menuButtonRowClassName} data-testid="chat-apps-open" data-pane-opener="" onClick={() => { onOpen(app); onClose() }}>
          <RailAppIcon app={app} className="gg-sidebar-launch-icon" /><span className={`${menuRowLabelClassName} truncate`}>{app.name}</span>
        </ButtonPrimitive>
      ))}
      {apps.length === 0 && <p className="px-3 py-3 text-[length:var(--font-caption)] text-[var(--text-secondary)]">{t('header.noApps')}</p>}
    </>
  )
}
