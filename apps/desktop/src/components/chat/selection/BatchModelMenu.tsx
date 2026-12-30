import { useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { useDevicesStore } from '../../../store/devicesContext'
import { useChatStore } from '../../../store/chatContext'
import { useToast } from '../../toastContext'
import { engineLabel } from '../../../lib/usage/engineLabel'
import { rendererLogger } from '../../../lib/log'
import { messageForUser } from '../../../lib/userFacingError'
import type { BatchConversationActions } from './useBatchConversationActions'
import { shortNameList } from '../../../lib/archiveOwnedAgent'
import { DropdownMenu, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, MenuSearch, searchableMenuClassName, useMenuSearch } from '../../ui/Menu'
import { readBatchModelMenu, setBatchModel, type BatchModelAgent, type BatchModelChoice, type BatchModelMenuData } from './batchAgentModels'

const log = rendererLogger('chat/batch-model')

/**
 * 换模型 on the batch bar: one menu, a group per harness naming the agents it changes, each listing the models all of
 * them can take. The lists are read when the menu opens.
 */
export function BatchModelMenu({ agents, review, trigger, disabled, submenu }: {
  agents: readonly { id: string; name: string }[]
  review?: Pick<BatchConversationActions, 'scope' | 'setChange' | 'agentOnly'>
  trigger: ReactElement
  disabled: boolean
  submenu?: boolean
}) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const otherGroups = [...new Set(agents.flatMap(a => review?.scope.get(a.id)?.otherGroups ?? []))]
  const { profilesById } = useChatStore('profilesById')
  const { devices } = useDevicesStore()
  const [menu, setMenu] = useState<BatchModelMenuData | null>(null)

  // Only the latest opening's read is shown: an earlier, slower one names agents that may no longer be selected.
  const reads = useRef(0)
  const read = () => {
    const current = ++reads.current
    const show = (data: BatchModelMenuData) => { if (current === reads.current) setMenu(data) }
    setMenu(null)
    const targets: BatchModelAgent[] = agents.flatMap(({ id, name }) => {
      const deviceId = profilesById[id]?.device_id
      if (!deviceId) return []
      const device = devices.find((one) => one.device_id === deviceId)
      // A phone's models are its task host's to list: it answers no computer link.
      const via = device && isPhoneDevice(device) ? 'phone' : device?.is_current_device ? 'local' : 'machine'
      return [{ id, name, deviceId, via }]
    })
    void readBatchModelMenu(targets).then(show, (error: unknown) => {
      log.error({ error: String(error) }, 'batch model menu read failed')
      show({ groups: [], unread: targets })
    })
  }

  const pick = async (targets: readonly BatchModelAgent[], choice: BatchModelChoice) => {
    const failed = await setBatchModel(targets, choice.selection)
    if (failed.length === 0) {
      return toast(targets.length === 1
        ? t('chatList.modelSwitched', { name: targets[0]!.name, model: choice.name })
        : t('chatList.modelsSwitched', { count: targets.length, model: choice.name }), 'success')
    }
    log.error({ error: String(failed[0]!.error), failed: failed.length, count: targets.length }, 'batch model switch failed')
    toast(t('chatList.modelSwitchFailed', { count: failed.length }), 'error',
      shortNameList(failed.map(({ agent, error }) => `· ${agent.name}: ${messageForUser(error)}`)).join('\n'))
  }

  const choose = (targets: readonly BatchModelAgent[], choice: BatchModelChoice) => {
    if (!review || !targets.some(a => review.scope.has(a.id))) return void pick(targets, choice)
    // A submenu unmounts on pick. Keep the review on the selection bar, with just this engine's targets.
    review.setChange({ targets, choice, apply: () => pick(targets, choice) })
  }
  const content = menu === null ? <DropdownMenuItem disabled>{t('common.loading')}</DropdownMenuItem> : <>
    <BatchModelList menu={menu} scope={review?.scope} onPick={choose} />
    {otherGroups.length > 0 && <div className="mt-1 max-w-72 border-t border-[var(--border)] px-3 py-2 text-xs leading-relaxed whitespace-normal text-[var(--muted-fg)]">
      {t('chatList.modelGroupScope', { names: shortNameList(otherGroups).join(t('chatList.nameSeparator')) })}
    </div>}
  </>
  const onOpenChange = (open: boolean) => { if (open) read() }
  if (submenu) return (
    <DropdownMenuSub onOpenChange={onOpenChange}>
      <DropdownMenuSubTrigger className="gg-batch-model-item" data-testid="conversation-batch-menu-model">{trigger}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className={searchableMenuClassName} data-testid="conversation-batch-model-menu">{content}</DropdownMenuSubContent>
    </DropdownMenuSub>
  )
  return (
    <DropdownMenu.Root onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger disabled={disabled} render={trigger} />
      <DropdownMenu.Content side="top" align={review?.agentOnly ? 'start' : 'center'} className={searchableMenuClassName} data-testid="conversation-batch-model-menu">{content}</DropdownMenu.Content>
    </DropdownMenu.Root>
  )
}

/** The models by group, under a search field once the list is long. It mounts with the menu, so a search starts empty. */
function BatchModelList({ menu, scope, onPick }: { menu: BatchModelMenuData; scope?: BatchConversationActions['scope']; onPick: (targets: readonly BatchModelAgent[], choice: BatchModelChoice) => void }) {
  const { t } = useTranslation('messaging')
  // Going back to the configuration an agent was set up with needs no model list, so it covers every agent picked.
  const everyone = [...menu.groups.flatMap((group) => group.agents), ...menu.unread]
  const original: BatchModelChoice = { id: '__original__', name: t('chatList.modelOriginal'), selection: { source: 'default' } }
  const rows = [
    ...(everyone.length > 0 ? [{ group: null, choice: original }] : []),
    ...menu.groups.flatMap((group) => group.choices.map((choice) => ({ group, choice }))),
  ]
  const { search, shown } = useMenuSearch(rows, (row) => row.choice.name)
  const names = (agents: readonly BatchModelAgent[]) => shortNameList(agents.map((agent) => scope?.get(agent.id)?.title ?? agent.name)).join(t('chatList.nameSeparator'))

  return <>
    {search ? <MenuSearch {...search} /> : null}
    {shown.some((row) => row.group === null) ? <DropdownMenuItem onClick={() => onPick(everyone, original)}>{original.name}</DropdownMenuItem> : null}
    {menu.groups.map((group) => {
      const choices = shown.filter((row) => row.group === group)
      // Nothing to pick in this group at all (not merely filtered out by the search): say why, never an empty menu.
      const none = group.choices.length === 0
      if (choices.length === 0 && !none) return null
      return (
        <DropdownMenuGroup key={group.agentType} label={`${engineLabel(group.agentType)} · ${names(group.agents)}`}>
          {none ? <DropdownMenuItem disabled><span className="block max-w-64 whitespace-normal">{
            group.signedOut.length > 0 ? t('chatList.modelSignedOut', { names: names(group.signedOut) })
              : t(group.agents.length > 1 ? 'chatList.modelNoneShared' : 'chatList.modelNone')
          }</span></DropdownMenuItem> : null}
          {choices.map(({ choice }) => (
            <DropdownMenuItem key={choice.id} onClick={() => onPick(group.agents, choice)}>
              {choice.name}
              {choice.tag ? <span className="ml-auto pl-3 text-[var(--muted-fg)]">{choice.tag}</span> : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      )
    })}
    {menu.unread.length > 0 ? <DropdownMenuItem disabled><span className="block max-w-64 whitespace-normal">{t('chatList.modelListFailed', { names: names(menu.unread) })}</span></DropdownMenuItem> : null}
  </>
}
