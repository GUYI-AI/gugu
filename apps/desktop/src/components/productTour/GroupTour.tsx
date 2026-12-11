import { useEffect, useState } from 'react'
import { i18n } from '@/i18n'
import { followLink } from '@/lib/guguLinks'
import { conversationLink } from '@gugu/core/shared/ui/guguLink'
import { GROUP_BUILD_STEPS, GROUP_INSIDE_STEPS } from '@/lib/groupTour'
import { dismissNotice } from '@/lib/notices'
import { useSidebarChatSignals, useSidebarChatView } from '@/lib/sidebarChatsBridge'
import { openGroupMemberPicker } from '@/lib/uiEvents'
import { ProductTour } from './ProductTour'
import { GROUP_TOUR_DONE_NOTICE, notifyGroupTourDone } from './githubStarNotice'

/** An explicit Help request is the only way to start the standalone group guide. */
export type GroupTourRequest = { at: number }
export function GroupTour({ userId, request }: { userId: string; request: GroupTourRequest | null }) {
  const signals = useSidebarChatSignals()
  const view = useSidebarChatView()
  const [finished, setFinished] = useState<GroupTourRequest | null>(null)
  const chatId = view.focusedChatId && signals?.listedGroups?.has(view.focusedChatId)
    ? view.focusedChatId : signals?.latestGroup ?? undefined
  useEffect(() => {
    if (request && request !== finished && chatId && view.focusedChatId !== chatId) followLink(conversationLink(chatId))
  }, [request, finished, chatId, view.focusedChatId])
  if (!request || request === finished || (chatId && view.focusedChatId !== chatId)) return null
  return <ProductTour key={request.at} userId={userId} chatId={chatId} replay standalone
    steps={[...GROUP_BUILD_STEPS, ...GROUP_INSIDE_STEPS]} start={chatId ? 'agent' : 'menu'}
    onDone={(status) => {
      setFinished(request)
      if (status === 'done') showDoneNotice(userId, chatId ?? view.focusedChatId)
    }} />
}

function showDoneNotice(userId: string, chatId: string | null | undefined) {
  const t = i18n.getFixedT(null, 'productTour')
  notifyGroupTourDone(userId, {
    key: GROUP_TOUR_DONE_NOTICE, tier: 'success', ongoing: true,
    title: () => t('group.doneTitle'), description: () => t('group.doneBody'),
    ...(chatId ? { action: { label: () => t('group.addMembers'), onClick: () => { openGroupMemberPicker(chatId); dismissNotice(GROUP_TOUR_DONE_NOTICE) } } } : {}),
  })
}
