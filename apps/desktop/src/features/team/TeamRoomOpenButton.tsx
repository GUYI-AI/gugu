import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { openLinkTarget } from '@/lib/guguLinks'
import { useChatStoreReader } from '@/store/chatContext'
import { confirmTeamRoomOpen } from './teamWorkspaceApi'
import { workspaceErrorCode } from './teamWorkspaceUiModels'
import type { CurrentTeamContext } from '../../session/shared/team/types'

export function TeamRoomOpenButton({ context, agentId, roomId, ready, onAccessLost }: {
  context: CurrentTeamContext; agentId: string; roomId: string; ready: boolean; onAccessLost: () => void
}) {
  const { t } = useTranslation('teamWorkspace')
  const readChat = useChatStoreReader()
  const pending = useRef<AbortController | null>(null)
  const [opening, setOpening] = useState(false), [failed, setFailed] = useState(false)
  useEffect(() => () => pending.current?.abort(), [])

  const hiddenHere = () => readChat().chats.some(chat => chat.id === roomId && chat.hidden)
  async function open() {
    if (!ready || pending.current) return
    if (hiddenHere()) return onAccessLost()
    const request = new AbortController()
    pending.current = request
    setOpening(true)
    setFailed(false)
    try {
      await confirmTeamRoomOpen(context, agentId, roomId, request.signal)
      if (request.signal.aborted) return
      if (hiddenHere()) return onAccessLost()
      // The ordinary shell owns phone Back, desktop placement, and settings overlays.
      await openLinkTarget({ kind: 'chat', chatId: roomId })
    } catch (error) {
      if (request.signal.aborted) return
      const code = workspaceErrorCode(error)
      if (code === 'workspace_room_unavailable' || code === 'workspace_agent_unavailable') onAccessLost()
      else setFailed(true)
    } finally {
      if (!request.signal.aborted) {
        pending.current = null
        setOpening(false)
      }
    }
  }

  return <>
    <Button size="sm" variant="secondary" disabled={!ready} aria-disabled={opening || !ready} aria-busy={opening} onClick={() => { void open() }}>
      {t(opening ? 'openingGroup' : 'openGroup')}
    </Button>
    {failed && <p className="gg-team-workspace-state" role="alert">{t('openGroupFailed')}</p>}
  </>
}
