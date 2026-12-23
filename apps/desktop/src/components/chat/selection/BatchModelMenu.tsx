import { useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useDevicesStore } from '../../../store/devicesContext'
import { useChatStore } from '../../../store/chatContext'
import { useToast } from '../../toastContext'
import { engineLabel } from '../../../lib/usage/engineLabel'
import { rendererLogger } from '../../../lib/log'
import { messageForUser } from '../../../lib/userFacingError'
import { shortNameList } from '../../../lib/archiveOwnedAgent'
import { DropdownMenu, DropdownMenuGroup, DropdownMenuItem } from '../../ui/Menu'
import { readBatchModelMenu, setBatchModel, type BatchModelAgent, type BatchModelChoice, type BatchModelMenuData } from './batchAgentModels'

const log = rendererLogger('chat/batch-model')

/**
 * 换模型 on the batch bar: one menu, a group per harness naming the agents it changes, each listing the models all of
 * them can take. The lists are read when the menu opens.
 */
export function BatchModelMenu({ agents, trigger, disabled }: {
  agents: readonly { id: string; name: string }[]
  trigger: ReactElement
  disabled: boolean
}) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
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
      return deviceId ? [{ id, name, deviceId, local: devices.some((device) => device.device_id === deviceId && device.is_current_device) }] : []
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

  const names = (rows: readonly BatchModelAgent[]) => shortNameList(rows.map((agent) => agent.name)).join(t('chatList.nameSeparator'))

  return (
    <DropdownMenu.Root onOpenChange={(open) => { if (open) read() }}>
      <DropdownMenu.Trigger disabled={disabled} render={trigger} />
      <DropdownMenu.Content side="top" align="center" data-testid="conversation-batch-model-menu">
        {menu === null ? <DropdownMenuItem disabled>{t('common.loading')}</DropdownMenuItem> : <>
          {menu.groups.map((group) => (
            <DropdownMenuGroup key={group.agentType} label={`${engineLabel(group.agentType)} · ${names(group.agents)}`}>
              {group.choices.map((choice) => (
                <DropdownMenuItem key={choice.id} onClick={() => void pick(group.agents, choice)}>
                  {choice.name}
                  {choice.tag ? <span className="ml-auto pl-3 text-[var(--muted-fg)]">{choice.tag}</span> : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          ))}
          {menu.unread.length > 0 ? <DropdownMenuItem disabled><span className="block max-w-64 whitespace-normal">{t('chatList.modelListFailed', { names: names(menu.unread) })}</span></DropdownMenuItem> : null}
        </>}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
}
