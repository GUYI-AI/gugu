import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from '@/lib/icons'
import { Avatar } from '../../Avatar'
import { Button } from '../../ui/Button'
import { DropdownMenu, MenuItem, MenuSearch, SEARCHABLE_MENU_MAX_HEIGHT, useMenuSearch } from '../../ui/Menu'
import { useOwnedAgents } from './channelAgents'

export function ChannelAgentPicker({
  agentId,
  onPick,
  testId,
}: {
  agentId: string | null
  onPick: (agentId: string) => void
  testId?: string
}) {
  const { t } = useTranslation('settings')
  const agents = useOwnedAgents()
  const [open, setOpen] = useState(false)
  const current = agents.find((agent) => agent.id === agentId) ?? null
  const { search, shown } = useMenuSearch(agents, (agent) => agent.display_name)
  if (agents.length === 0) {
    return <span className="text-[length:var(--font-body)] text-[var(--muted-fg)]">{t('channels.noAgents')}</span>
  }
  return (
    <DropdownMenu.Root open={open} modal={false} onOpenChange={(next) => { setOpen(next); if (!next) search?.onChange('') }}>
      <DropdownMenu.Trigger
        data-testid={testId}
        aria-haspopup="menu"
        render={(
          <Button size="sm" variant={current ? 'secondary' : 'primary'} className="max-w-[220px] shrink-0">
            {current ? <Avatar name={current.display_name} avatarUrl={current.avatar} seed={current.id} size="xs" isAgent /> : null}
            <span className="truncate">{current ? current.display_name : t('channels.pickAgent')}</span>
            <ChevronDown aria-hidden className="size-3.5 shrink-0 opacity-60" />
          </Button>
        )}
      />
      <DropdownMenu.Content side="bottom" align="end" sideOffset={4} zIndex="var(--z-settings-modal)" aria-label={t('channels.agentLabel')} className="w-[240px]" style={{ maxHeight: SEARCHABLE_MENU_MAX_HEIGHT }}>
        {search ? <MenuSearch {...search} /> : null}
        {shown.map((agent) => (
          <MenuItem
            key={agent.id}
            data-testid={`channel-agent-option-${agent.id}`}
            icon={<Avatar name={agent.display_name} avatarUrl={agent.avatar} seed={agent.id} size="xs" isAgent />}
            checked={agent.id === agentId}
            onClick={() => {
              setOpen(false)
              if (agent.id !== agentId) onPick(agent.id)
            }}
          >
            {agent.display_name}
          </MenuItem>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
}
