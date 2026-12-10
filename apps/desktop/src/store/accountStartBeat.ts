import { useEffect, type MutableRefObject } from 'react'
import type { AccountRevisionCoordinator, AccountRevisionEvent, AccountRevisionListener, AccountRevisionResync } from '../lib/accountRevisionCoordinator'
import { onBack, onChannel, onLink } from '../lib/connection/connectionOwner'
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
 * @@@account-start-beat - one owner for the account's beat. Until the repository and coordinator have started, the link
 * coming back advances that start again (a transient snapshot failure is one failed step, not a dead account). Afterwards
 * the account's events channel standing again restarts the drain's and each consumer's backoff (only a return clears a
 * read clock, SPEC §2.3); an ordinary hint respects it. Focus and visibility are not connectivity events.
 * The app coming back (@@@back: the person returned, the system resumed, the OS came online — not focus) resumes the
 * drain at once too: it reads from its cursor over HTTP, so it need not wait for the socket, and the drain when the
 * channel stands again still covers what came in between.
 */
export function useAccountStartBeat(userId: string | null | undefined, ports: {
  getImRepository: () => Promise<AccountImRepository>
  getRevisionCoordinator: () => Promise<AccountRevisionCoordinator>
  coordinatorRef: MutableRefObject<AccountRevisionCoordinator | null>
  registrationsRef: MutableRefObject<Set<RevisionRegistration>>
  paintLocal: (repository: AccountImRepository) => void
  loadChats: () => Promise<unknown>
  clearChats: () => void
  setChatsLoad: (state: 'unread' | 'failed') => void
  repositoryRef: { readonly current: AccountImRepository | null }
}): void {
  const { getImRepository, getRevisionCoordinator, coordinatorRef, registrationsRef, paintLocal, loadChats, clearChats, setChatsLoad } = ports
  useEffect(() => {
    if (!userId) {
      clearChats(); setChatsLoad('unread') // 换号 / 登出:上一个号的读失败 ❌ 带到下一个号的「群」那一格
      return
    }
    let cancelled = false
    let opened = false
    const open = () => {
      if (!opened) void getImRepository()
        .then(async (repository) => {
          if (cancelled || opened) return
          opened = true
          paintLocal(repository) // initialization may have rebuilt the store from the account snapshot
          await loadChats()
        })
        .catch((err: unknown) => {
          storeLog.error({ error: err }, 'open IM repository failed')
          if (!cancelled) setChatsLoad('failed') // an empty list here is a failure, not "no conversations"
        })
    }
    open()
    const beat = (kind: 'wake' | 'resume' = 'wake') => {
      open()
      const coordinator = coordinatorRef.current
      if (coordinator) coordinator[kind]()
      else if (registrationsRef.current.size > 0) void getRevisionCoordinator().catch((error: unknown) => revisionLog.error({ error }, 'coordinator failed'))
    }
    const stopLink = onLink((link) => { if (link === 'up' && !coordinatorRef.current) beat() })
    const eventsTopic = `gugu:user:${userId}:events`
    const stopStood = onChannel((topic, state) => { if (topic === eventsTopic && state === 'stood') beat('resume') })
    const stopBack = onBack(() => beat('resume'))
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
      stopLink()
      stopStood()
      stopBack()
      window.removeEventListener('gugu:ios-push-reconcile', wake)
      stopNative?.()
      window.removeEventListener(nativePersonalPublicationChannel.name, onPhone)
      forgetMessageAgentWakes()
    }
  }, [coordinatorRef, getImRepository, getRevisionCoordinator, loadChats, paintLocal, registrationsRef, clearChats, setChatsLoad, userId])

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
