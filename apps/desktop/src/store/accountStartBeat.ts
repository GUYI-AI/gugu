import { useEffect, type MutableRefObject } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { AccountRevisionCoordinator, AccountRevisionEvent, AccountRevisionListener, AccountRevisionResync } from '../lib/accountRevisionCoordinator'
import { requests } from '../lib/connection/clock'
import { link } from '../lib/connection/link'
import type { AccountImRepository } from '../lib/imRepository'
import { rendererLogger } from '../lib/log'
import { forgetMessageAgentWakes } from '../lib/messageAgentWakes'
import { desktopIpc } from '../platform/desktopIpc'
import { nativePersonalPublicationChannel } from '../session/shared/core/sessions/sessionEvents'
import { provideImRepositoryOpener } from '../lib/imRepository'

const revisionLog = rendererLogger('chat/account-revision')
const storeLog = rendererLogger('chat/store')

/** @@@revision-registrations - consumers outlive a failed account start: each waits here until a coordinator exists. */
export type RevisionRegistration = {
  events: AccountRevisionEvent | readonly AccountRevisionEvent[]
  listener: AccountRevisionListener
  resync: AccountRevisionResync
  unsubscribe: (() => void) | null
}

/**
 * @@@account-start-beat - one owner for the account's reconcile beat: the screen is to be read again (the link is back, or
 * the person is while pushes are down) or a hint came. Until the repository and coordinator have started, each beat
 * advances that start again, and a failed start has its turn on the retry clock (a transient snapshot failure is one failed
 * step, not a dead account); afterwards a return restarts the drain backoff and an ordinary hint respects it.
 */
export function useAccountStartBeat(userId: string | null | undefined, ports: {
  getImRepository: () => Promise<AccountImRepository>
  getRevisionCoordinator: () => Promise<AccountRevisionCoordinator>
  coordinatorRef: MutableRefObject<AccountRevisionCoordinator | null>
  registrationsRef: MutableRefObject<Set<RevisionRegistration>>
  paintLocal: (repository: AccountImRepository) => void
  loadChats: () => Promise<unknown>
  setChats: (rows: ChatItem[]) => void
  setChatsLoad: (state: 'unread' | 'failed') => void
  repositoryRef: { readonly current: AccountImRepository | null }
}): void {
  const { getImRepository, getRevisionCoordinator, coordinatorRef, registrationsRef, paintLocal, loadChats, setChats, setChatsLoad } = ports
  useEffect(() => {
    if (!userId) {
      setChats([]); setChatsLoad('unread') // 换号 / 登出:上一个号的读失败 ❌ 带到下一个号的「群」那一格
      return
    }
    let cancelled = false
    let opened = false
    const open = () => {
      if (!opened) void getImRepository()
        .then(async (repository) => {
          if (cancelled || opened) return
          opened = true
          requests.done('account open')
          paintLocal(repository) // initialization may have rebuilt the store from the account snapshot
          await loadChats()
        })
        .catch((err: unknown) => {
          storeLog.error({ error: err }, 'open IM repository failed')
          if (cancelled) return
          setChatsLoad('failed') // an empty list here is a failure, not "no conversations"
          if (!opened) requests.failed('account open', () => beat())
        })
    }
    open()
    const beat = (kind: 'wake' | 'resume' = 'wake') => {
      open()
      const coordinator = coordinatorRef.current
      if (coordinator) coordinator[kind]()
      else if (registrationsRef.current.size > 0) void getRevisionCoordinator().then(() => requests.done('account log'), (error: unknown) => {
        revisionLog.error({ error }, 'coordinator failed')
        if (!cancelled) requests.failed('account log', () => beat())
      })
    }
    const stopBeat = link.onLook(() => beat('resume'))
    const wake = () => beat()
    window.addEventListener('gugu:ios-push-reconcile', wake)
    const onPublication = (data: unknown) => {
      const hint = data as { accountId?: unknown; revision?: unknown } | null
      if (hint?.accountId !== userId || typeof hint.revision !== 'string' || !/^(0|[1-9]\d*)$/.test(hint.revision)) return
      open()
      if (coordinatorRef.current) coordinatorRef.current.wake(hint.revision)
      else beat()
    }
    const stopNative = desktopIpc()?.eventOn(nativePersonalPublicationChannel.name, onPublication)
    const onPhone = (event: Event) => onPublication((event as CustomEvent<unknown>).detail)
    window.addEventListener(nativePersonalPublicationChannel.name, onPhone)
    // Reads this account could not write, and wakes it read, are this account's: they never carry over to the next one.
    return () => {
      cancelled = true
      stopBeat()
      window.removeEventListener('gugu:ios-push-reconcile', wake)
      stopNative?.()
      window.removeEventListener(nativePersonalPublicationChannel.name, onPhone)
      requests.done('account open')
      requests.done('account log')
      forgetMessageAgentWakes()
    }
  }, [coordinatorRef, getImRepository, getRevisionCoordinator, loadChats, paintLocal, registrationsRef, setChats, setChatsLoad, userId])

  // Read models outside the chat provider open this account's repository through the same opener the beat advances
  // (@@@one-opener): after a failed open, the next reader opens again just as the next beat does.
  const { repositoryRef } = ports
  useEffect(() => {
    if (!userId) return
    return provideImRepositoryOpener(userId, {
      open: getImRepository,
      now: () => repositoryRef.current?.accountId === userId ? repositoryRef.current : null,
    })
  }, [getImRepository, repositoryRef, userId])
}
