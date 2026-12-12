import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { CommandItem } from '@gugu/session-ui/react/components'
import { replica, useReplica, useReplicaFetching } from '@/lib/replica'
import { rendererLogger } from '@/lib/log'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { usePromptLibrary } from '@renderer/features/library/prompts/use-prompt-library'
import { promptSlashItems } from '@renderer/features/library/prompts/prompt-slash-items'
import { filterSlashCommands, groupSlashItems } from '@renderer/features/sessions/acp/slash-command-matching'
import { conversationOptionClient } from './sessionTimelineClient'
import { creationSkills } from './create-skills-read'
import { creationSkillsHostMethodMissing } from './create-skills'
import './create-controls-catalog'
import { commandReading, mobileSlashItems, readMobileSlashCommands } from './mobile-slash-menu'

const RETRY_SKILLS = 'phone:skills:retry'
const log = rendererLogger('mobile-slash-menu')

const commandOptions = replica({
  name: 'mobileConversationCommandOptions',
  scope: 'account',
  read: (_owner: string, deviceId: string, sessionId: string, local: boolean, _opening: string) =>
    readMobileSlashCommands(
      () => conversationOptionClient({ deviceId, sessionId, local }).read({ includeAdvertisedCommands: true }),
      () => log.warn({}, 'Could not read the command list from the host'),
    ),
  fresh: 0,
  keep: 0,
})

export function useMobileSlashMenu(target: {
  deviceId: string; sessionId: string; local: boolean; reachable: boolean; harness?: string; projectId?: string | null
} | null) {
  const scope = target ? JSON.stringify([target.deviceId, target.sessionId, target.local]) : null
  // One read per opening; the previous visit's answer cannot be the new menu's empty result.
  const [visit, setVisit] = useState<{ scope: string; id: string; open: boolean } | null>(null)
  const current = visit?.scope === scope ? visit : null
  const open = current?.open === true
  const onOpenChange = useCallback((shown: boolean) => {
    if (!scope) return
    if (shown) {
      const next = { scope, id: crypto.randomUUID(), open: true }
      setVisit(last => last?.scope === scope && last.open ? last : next)
    } else {
      setVisit(last => last?.scope === scope && last.open ? { ...last, open: false } : last)
    }
  }, [scope])
  const { t } = useTranslation('mobileCreateControls')
  const reachable = target?.reachable
  const { value: prompts, overrides } = usePromptLibrary(open)
  const args: [string, string, boolean, string] | null = target?.reachable && current
    ? [target.deviceId, target.sessionId, target.local, current.id] : null
  const reading = useReplica(commandOptions, args, { read: open })
  const { advertised, fallback: readSkills } = commandReading(reading, useReplicaFetching(commandOptions, args))
  const fallback = useReplica(creationSkills, open && target?.reachable && target.harness && readSkills
    ? [target.deviceId, target.harness, target.projectId ?? null] : null)
  const skills = fallback.state === 'value' && !fallback.error ? fallback.value.skills : undefined
  const retry = fallback.state !== 'unknown' && fallback.error && !creationSkillsHostMethodMissing(fallback.error) ? fallback.retry : undefined
  const query = useCallback(async (search: string) => {
    const sections = { commands: translateSessionMessage('chat.commands'), skills: translateSessionMessage('chat.skills'),
      prompts: translateSessionMessage('chat.promptCommandsGroup') }
    const own: CommandItem[] = reachable ? (['model', 'effort'] as const).map(name => ({ id: `client:${name}`, name, token: `/${name}`,
      label: `/${name}`, description: translateSessionMessage(`composer.${name}`), behavior: 'execute', kind: 'client-command' })) : []
    const items = groupSlashItems(
      filterSlashCommands([...own, ...mobileSlashItems(advertised, skills ?? [])], search),
      promptSlashItems(prompts, overrides, sections.prompts, search).filter(item => !item.sectionAction),
      sections,
      retry ? [{ id: RETRY_SKILLS, name: t('retry'), label: t('retry'), description: t('failedSkills'),
        behavior: 'execute', keepQuery: true }] : [],
    )
    return { items, emptyLabel: open && advertised && !items.length ? translateSessionMessage('chat.noMatchingCommands') : undefined }
  }, [open, reachable, advertised, skills, prompts, overrides, retry, t])
  return {
    advertised,
    query: target ? query : undefined,
    onOpenChange: target ? onOpenChange : undefined,
    onCommand: retry ? (item: CommandItem) => { if (item.id === RETRY_SKILLS) void retry() } : undefined,
  }
}
