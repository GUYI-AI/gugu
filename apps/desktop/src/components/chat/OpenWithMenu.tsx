import { AppWindow, ExternalLink, FolderOpen } from '@/lib/icons'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@renderer/lib/ui/dropdown-menu'
import { FILE_MANAGER, useOpenWith, type OpenTarget, type OpenWithRow } from '@renderer/lib/local-file-actions'
import { Button as TriggerButton } from '@renderer/lib/ui/button'
import { Button } from '../ui/Button'
import { MenuItem, MenuSeparator, MenuSubmenu } from '../ui/Menu'

/**
 * 「打开方式 ›」 (@@@file-openers), drawn where the menu that names the file is: the system's programs for it, then the
 * file manager. Nothing while the system has not answered, or for a file not on this computer.
 */
const iconOf = (row: OpenWithRow, size?: number) => row.key === FILE_MANAGER ? <FolderOpen size={size} /> : <AppWindow size={size} />
const split = (rows: OpenWithRow[]) => ({ programs: rows.filter((row) => row.key !== FILE_MANAGER), manager: rows.find((row) => row.key === FILE_MANAGER) })

/** In a message's menu (MsgMoreMenu): `done` closes it. */
export function OpenWithSubmenu({ target, done }: { target: OpenTarget; done: () => void }) {
  const { programs, manager } = split(useOpenWith(target))
  if (!programs.length && !manager) return null
  const row = (one: OpenWithRow) => <MenuItem key={one.key} icon={iconOf(one, 15)} data-testid={`open-with-${one.key === FILE_MANAGER ? 'file-manager' : 'program'}`} onClick={() => { one.open(); done() }}>{one.label}</MenuItem>
  return <MenuSubmenu icon={<AppWindow size={15} />} label={translateSessionMessage('file.openWith')} data-testid="message-action-openWith">
    {programs.map(row)}
    {programs.length && manager ? <MenuSeparator /> : null}
    {manager ? row(manager) : null}
  </MenuSubmenu>
}

/** In a file tab's ⋯ (MessageFilePreviewPanel). */
export function OpenWithDropdownSub({ target }: { target: OpenTarget }) {
  const { programs, manager } = split(useOpenWith(target))
  if (!programs.length && !manager) return null
  const row = (one: OpenWithRow) => <DropdownMenuItem key={one.key} data-testid={`open-with-${one.key === FILE_MANAGER ? 'file-manager' : 'program'}`} onClick={one.open}>{iconOf(one)}{one.label}</DropdownMenuItem>
  return <DropdownMenuSub>
    <DropdownMenuSubTrigger data-testid="file-open-with"><AppWindow />{translateSessionMessage('file.openWith')}</DropdownMenuSubTrigger>
    <DropdownMenuSubContent>
      {programs.map(row)}
      {manager ? row(manager) : null}
    </DropdownMenuSubContent>
  </DropdownMenuSub>
}

/**
 * Under a preview not in a tab: a button that opens 「打开方式 ›」's rows. Where the system lists none (the web, a phone),
 * `fallback` is the platform's own hand-off, one button.
 */
export function OpenWithButton({ target, fallback }: { target: OpenTarget; fallback?: { label: string; open: () => void } }) {
  const { programs, manager } = split(useOpenWith(target))
  if (!programs.length && !manager) return fallback
    ? <Button variant="secondary" size="sm" aria-label={fallback.label} title={fallback.label} onClick={fallback.open}><ExternalLink size={15} />{fallback.label}</Button>
    : null
  const row = (one: OpenWithRow) => <DropdownMenuItem key={one.key} onClick={one.open}>{iconOf(one)}{one.label}</DropdownMenuItem>
  return <DropdownMenu>
    <DropdownMenuTrigger render={<TriggerButton variant="secondary" size="sm" data-testid="file-open-with" />}><AppWindow size={15} />{translateSessionMessage('file.openWith')}</DropdownMenuTrigger>
    <DropdownMenuContent align="start">
      {programs.map(row)}
      {manager ? row(manager) : null}
    </DropdownMenuContent>
  </DropdownMenu>
}
