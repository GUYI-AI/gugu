import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { GroupCollabSnapshot, MessageItem } from '@gugu/core/shared/types/chat'
import { replySource, sourceChatMatches } from '@gugu/session-core/session-record/reply-process'
import { isCreditExhaustion, teamCreditReason } from '@gugu/session-core/session-record/team-credits'
import { useAgentWatchSession } from '@/components/session-watch/useAgentWatchSession'
import { readComposerVerb, setComposerVerb } from '@/lib/composerVerbBridge'
import { findTourReply, ProductTourCardResult, publishProductTourResult, shouldOpenGroupCreation, tourSourceCard, useProductTourRun, type TourLaunch, type TourResult } from '@/lib/productTourTask'
import { creditExhaustionPrompt } from '@/lib/billing/creditExhaustion'
import { useDevicesStore } from '@/store/devicesContext'
import { useThisDeviceId } from '@/store/thisDevice'
import { failureText } from '@renderer/features/sessions/gugu-reason'
import { translateSessionMessage as t } from '@renderer/localization/locale-store'
import { useAvatarIdentity } from '@/lib/avatarIdentity'

export function ProductTourGroup({ chatId, name, userId, members, roster, messages, children }: {
  chatId?: string | null; name: string; userId?: string; members?: readonly string[] | null
  roster: GroupCollabSnapshot | null; messages: readonly MessageItem[]; children: ReactNode
}) {
  const entered = useRef<string | null>(null)
  const run = useProductTourRun(chatId)
  const [shown, setShown] = useState<{ chatId?: string | null; result: TourResult }>()
  if (run?.result && (shown?.chatId !== chatId || shown?.result !== run.result)) setShown({ chatId, result: run.result })
  useLayoutEffect(() => {
    if (!chatId) { entered.current = null; return }
    if (!roster || !members || entered.current === chatId) return
    entered.current = chatId
    if (shouldOpenGroupCreation(userId, members, roster) && !readComposerVerb(chatId)) setComposerVerb(chatId, 'task', undefined, { name, joinable: true })
  }, [chatId, name, userId, members, roster])
  return <ProductTourCardResult.Provider value={shown?.chatId === chatId ? shown?.result : undefined}>
    {chatId && run && <ProductTourTurn chatId={chatId} launch={run.launch} messages={messages} />}
    {children}
  </ProductTourCardResult.Provider>
}

function ProductTourTurn({ chatId, launch, messages }: { chatId: string; launch: TourLaunch; messages: readonly MessageItem[] }) {
  const card = useMemo(() => tourSourceCard(chatId, launch, messages), [chatId, launch, messages])
  const reply = card && findTourReply(chatId, launch.cardId, card.agentUserId, messages)
  const agentName = useAvatarIdentity(card?.agentUserId ?? '')?.display_name || card?.agentName
  const localId = useThisDeviceId()
  const { devices } = useDevicesStore()
  const local = !!card && card.deviceId === localId
  const offline = !!card && !local && devices.some((device) => device.device_id === card.deviceId && device.is_online === false)
  // One existing owner-scoped timeline, only the new guide's unfinished first turn; no background read of other agents.
  const watch = !!localId && !!card && !reply && !offline
  const { timeline } = useAgentWatchSession(watch ? card.deviceId : null, watch ? card.sessionId : null, watch, undefined, false, local)
  const result = useMemo(() => {
    if (!card || !agentName) return
    const base = { cardId: launch.cardId, agentName }
    if (reply) return { ...base, replyId: reply.id, fileName: reply.file_metadata?.status === 'ready' ? reply.file_metadata.revision.file_name : undefined }
    const outcome = timeline.turns.find((turn) => {
      const source = replySource(turn)
      return source && sourceChatMatches(source, chatId) && source.messageId?.replace(/^msg:/, '') === launch.cardId
    })?.outcome
    const team = outcome?.kind === 'error' && teamCreditReason(outcome.detail)
    if (team) return { ...base, failure: t(team === 'team_credits_exhausted' ? 'transcript.teamCreditsExhausted' : 'transcript.teamMonthlyCapReached') }
    if (outcome && isCreditExhaustion(outcome)) {
      const { text, action } = creditExhaustionPrompt()
      return { ...base, failure: text, ...(action ? { recharge: true as const } : {}) }
    }
    if (outcome?.kind === 'error') return { ...base, failure: outcome.said || outcome.detail ? failureText(outcome.said ?? outcome.detail!, t) : t('transcript.turnFailed', { reason: '' }) }
    if (offline) return { ...base, failure: t('transcript.waitingHostOffline') }
  }, [chatId, launch, card, agentName, reply, timeline.turns, offline])
  useLayoutEffect(() => {
    if (result) publishProductTourResult(chatId, launch, result)
  }, [chatId, launch, result])
  return null
}
