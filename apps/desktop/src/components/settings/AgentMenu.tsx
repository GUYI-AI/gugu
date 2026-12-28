import { useState, type ComponentProps } from 'react'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { Avatar } from '../Avatar'
import { DropdownMenu, MenuItem, MenuSearch, searchableMenuClassName, useMenuSearch } from '../ui/Menu'

/** A button that opens a menu of Agents, face and name, searchable once the list is long. */
export function AgentMenu({ agents, checkedId, onPick, label, empty, trigger, testId }: {
  agents: readonly ContactUser[]
  checkedId?: string | null
  onPick: (agentId: string) => void
  /** The menu's accessible name. */
  label: string
  /** Said in place of the rows when there is nobody to pick. */
  empty?: string
  trigger: ComponentProps<typeof DropdownMenu.Trigger>['render']
  testId?: string
}) {
  const [open, setOpen] = useState(false)
  const { search, shown } = useMenuSearch(agents, (agent) => agent.display_name)
  return (
    <DropdownMenu.Root open={open} modal={false} onOpenChange={(next) => { setOpen(next); if (!next) search?.onChange('') }}>
      <DropdownMenu.Trigger data-testid={testId} aria-haspopup="menu" render={trigger} />
      <DropdownMenu.Content side="bottom" align="end" sideOffset={4} zIndex="var(--z-settings-modal)" aria-label={label} className={searchableMenuClassName}>
        {search ? <MenuSearch {...search} /> : null}
        {!agents.length && empty ? <MenuItem disabled>{empty}</MenuItem> : null}
        {shown.map((agent) => (
          <MenuItem
            key={agent.id}
            data-testid={`agent-option-${agent.id}`}
            icon={<Avatar name={agent.display_name} avatarUrl={agent.avatar} seed={agent.id} size="xs" isAgent />}
            checked={checkedId === undefined ? undefined : agent.id === checkedId}
            onClick={() => { setOpen(false); onPick(agent.id) }}
          >
            {agent.display_name}
          </MenuItem>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
}
