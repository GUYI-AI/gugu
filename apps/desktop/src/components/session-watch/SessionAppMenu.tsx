import { useTranslation } from 'react-i18next'
import { AppWindow, MessageCircle } from '@/lib/icons'
import { Button } from '@/components/ui/Button'
import { DropdownMenu, MenuItem, MenuRow, MenuSearch, SEARCHABLE_MENU_MAX_HEIGHT, useMenuSearch } from '@/components/ui/Menu'
import { Unknown } from '@/components/ui/Unknown'

type SessionAppMenuProps = {
  appKind: string | null; apps: readonly { kind: string; name: string }[]
  /** More rows are not known yet (the installed Apps unread): a placeholder row holds their place. */
  pending?: boolean
  onOpenApp: (kind: string) => void; onConversation: () => void
}

export function SessionAppMenuItems({ appKind, apps, pending = false, onOpenApp, onConversation }: SessionAppMenuProps) {
  const { t } = useTranslation('main')
  const { search, shown } = useMenuSearch(apps, app => app.name)
  return <>
    {search && <MenuSearch {...search} />}
    <MenuItem icon={<MessageCircle size={16} />} checked={!appKind} onClick={onConversation}>{t('shell.chats')}</MenuItem>
    {shown.map(app => <MenuItem key={app.kind} icon={<AppWindow size={16} />} checked={appKind === app.kind} onClick={() => onOpenApp(app.kind)}>{app.name}</MenuItem>)}
    {pending ? <MenuRow><Unknown className="w-24" /></MenuRow> : null}
  </>
}

/** App navigation around one conversation; there are no chat/task conversation modes. */
export function SessionAppMenu({ appKind, apps, pending = false, onOpenApp, onConversation }: SessionAppMenuProps) {
  const { t } = useTranslation('main')
  if (!apps.length) return null
  const label = apps.find(app => app.kind === appKind)?.name ?? t('shell.chats')
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger render={<Button variant="ghost" size="sm" className="max-w-36" title={label}>{appKind ? <AppWindow size={16} /> : <MessageCircle size={16} />}<span className="min-w-0 truncate">{label}</span></Button>} />
    <DropdownMenu.Content align="end" style={{ maxHeight: SEARCHABLE_MENU_MAX_HEIGHT }}>
      <SessionAppMenuItems appKind={appKind} apps={apps} pending={pending} onOpenApp={onOpenApp} onConversation={onConversation} />
    </DropdownMenu.Content>
  </DropdownMenu.Root>
}
