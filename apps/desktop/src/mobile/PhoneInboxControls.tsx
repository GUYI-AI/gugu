import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'
import { ListTree, X } from '@/lib/icons'
import { Button } from '@/components/ui/Button'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuGroup, DropdownMenuSeparator } from '@/components/ui/Menu'
import { NotConnected } from '@/components/connection/LinkDown'
import { useNetworkOnline } from '@/hooks/useNetworkOnline'
import { SIDEBAR_CONVERSATION_TYPES, SIDEBAR_MESSAGE_FILTERS, toggleSidebarFilter, useSidebarFilters } from '@/lib/sidebarChatsBridge'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { CLISpinner } from '@renderer/lib/components/cliSpinner'

export function PhoneInboxTitle({ count, pressed, onToggle }: { count: number; pressed: boolean; onToggle: () => void }) {
  const { t } = useTranslation('main')
  const { translate } = useSessionMessages()
  const online = useNetworkOnline()
  return (
    <span className="gg-phone-inbox-title">
      <span>{t('shell.messagesMobile')}</span>
      <NotConnected />
      {(online || pressed) && (count > 0 || pressed) && (
        <Button variant="ghost" data-testid="phone-running-only" aria-pressed={pressed}
          aria-label={translate('palette.activeSessions') + ' ' + count} onClick={onToggle}>
          <span><CLISpinner className="text-current" /><b>{count}</b></span>
        </Button>
      )}
    </span>
  )
}

export function PhoneInboxFilters() {
  const { translate } = useSessionMessages()
  const filters = useSidebarFilters()
  const label = translate('sidebar.filterTypes')
  const groups = [
    { label: translate('sidebar.filterGroup.status'), options: SIDEBAR_MESSAGE_FILTERS.map(key => ({ key, label: translate(`sidebar.filterMessage.${key}`) })) },
    { label: translate('sidebar.filterGroup.type'), options: SIDEBAR_CONVERSATION_TYPES.map(key => ({ key, label: translate(`sidebar.filterType.${key}`) })) },
  ]
  return (
    <div data-testid="phone-inbox-filters" className="gg-phone-filters">
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger aria-label={label}>
          <ListTree />
          {filters.length === 0 && <span>{translate('sidebar.filterMessage.all')}</span>}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="start" sideOffset={0} aria-label={label} data-testid="phone-filter-menu">
          {groups.map((group, index) => (
            <Fragment key={group.label}>
              {index > 0 && <DropdownMenuSeparator />}
              <DropdownMenuGroup label={group.label}>
                {group.options.map(option => (
                  <DropdownMenuCheckboxItem key={option.key} checked={filters.includes(option.key)} closeOnClick={false}
                    onCheckedChange={() => toggleSidebarFilter(option.key)}>{option.label}</DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuGroup>
            </Fragment>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      {groups.map(group => group.options.map(({ key, label: name }) => filters.includes(key) && (
        <Button key={key} variant="ghost" data-filter={key} onClick={() => toggleSidebarFilter(key)}
          aria-label={translate('sidebar.removeFilter', { name })}>{name}<X /></Button>
      )))}
    </div>
  )
}
