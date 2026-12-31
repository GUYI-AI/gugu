import { atCapacity, useGroupLimits } from '@/lib/usage/useLimitItems'
import { useTranslation } from 'react-i18next'
import { Plus, SquarePen, UserPlus } from '@/lib/icons'
import { openGroupMemberPicker, UI_EVENTS } from '../../lib/uiEvents'
import { platform } from '../../platform'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../session/renderer/lib/ui/tooltip'
import { IconButton } from '../ui/IconButton'
import { DropdownMenu, MenuItem } from '../ui/Menu'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { cloneElement, type ReactElement } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'

/** The shell opens the creation composer for this group. */
const newAgentInGroup = (chatId: string) => window.dispatchEvent(new CustomEvent(UI_EVENTS.createAgentInGroup, { detail: { chatId } }))

/**
 * A group's 「+」(owner 11-14): the info page's members row and the members page's title both draw this. Two items: 「添加成员」 = the one member picker (people and existing agents, GroupAddMembersHost),
 * 「新建 Agent」 = the group's new-agent entry. An item the viewer cannot use is not drawn; with neither, no 「+」.
 * The picker opens over whatever page the 「+」 is on, so closing it lands back there.
 */
export function GroupAddMenu({ chatId, canAddMembers, onNewAgent = () => newAgentInGroup(chatId), size = 'md', className, labeled = false }: {
  chatId: string
  /** groupInviteAccess(...).showInvite where the settings are at hand. */
  canAddMembers: boolean
  onNewAgent?: () => void
  size?: 'sm' | 'md'
  className?: string
  /** 详情页的群成员块(第 16 版):「+ 添加」一枚小字钮,同一个菜单。 */
  labeled?: boolean
}) {
  const { t } = useTranslation('messaging')
  const canNewAgent = platform.capabilities.sessionHost
  const { members, agents } = useGroupLimits(canAddMembers || canNewAgent ? chatId : null, false)
  const full = atCapacity(members)
  const noAgent = full || atCapacity(agents)
  if (!canAddMembers && !canNewAgent) return null
  return (
    <DropdownMenu.Root modal={false}>
      <AddTrigger render={(trigger) => <DropdownMenu.Trigger render={trigger} />} size={size} className={className} labeled={labeled} />
      {/* The menu closing ❌ hands focus back to the 「+」: the picker it opened has taken it (and Escape with it). */}
      <DropdownMenu.Content side="bottom" align="end" sideOffset={4} finalFocus={false}>
        {canAddMembers ? <MenuItem icon={<UserPlus size={16} />} data-testid="group-add-members" disabled={full} onClick={() => openGroupMemberPicker(chatId)}>{t('group.memberList.addMembers')}</MenuItem> : null}
        {canNewAgent ? <MenuItem icon={<SquarePen size={16} />} data-testid="group-add-new-agent" disabled={noAgent} onClick={onNewAgent}>{t('group.memberList.newAgent')}</MenuItem> : null}
        {labeled && (full || noAgent && canNewAgent) && <div role="status" className="max-w-64 px-2 py-1 text-[length:var(--font-caption)] text-[var(--text-secondary)]">{full ? members?.message : agents?.message}</div>}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
}

/**
 * A topic's 「+」 where a group draws its add menu (the details members block, the members page's title): the group's button,
 * opening the group's one member picker on this topic. Drawn for whoever has a seat in the topic.
 */
export function TopicAddButton({ chat, canAdd, labeled, size, className }: { chat: ChatItem; canAdd: boolean; labeled?: boolean; className?: string; size?: 'sm' | 'md' }) {
  const group = chat.source_chat_id
  if (!canAdd || !group) return null
  return <AddTrigger labeled={labeled} size={size} className={className}
    render={(button) => cloneElement(button as ReactElement<{ onClick?: () => void; 'data-testid'?: string }>, { onClick: () => openGroupMemberPicker(group, chat.id), 'data-testid': 'topic-add-members' })} />
}

/** The 「+」 itself, as the group's menu draws it: 「+ 添加」 on a details members block (`labeled`), else the icon. */
function AddTrigger({ render, size = 'md', className, labeled = false }: {
  /** Wraps the button in what it opens (a menu trigger), or adds its click. */
  render: (button: ReactElement) => ReactElement
  size?: 'sm' | 'md'
  className?: string
  labeled?: boolean
}) {
  const { t } = useTranslation('messaging')
  const label = t('group.memberList.add')
  return (
    <Tooltip>
      {render(<TooltipTrigger render={labeled
        ? <ButtonPrimitive aria-label={label} data-group-add-menu="" className="inline-flex h-[22px] items-center gap-[5px] rounded-full px-2 text-[length:var(--font-caption)] text-[var(--muted-fg)] hover:bg-row-hover">
            {/* Move the plus from 8px to 5px while keeping the label and hit box in place. */}
            <Plus size={12} className="@min-[380px]/details:-ms-0.75 @min-[380px]/details:me-0.75" />
            <span className="@max-[380px]/details:hidden">{label}</span>
          </ButtonPrimitive>
        : <IconButton size={size} tone="strong" aria-label={label} data-group-add-menu="" className={className}><Plus /></IconButton>
      } />)}
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
