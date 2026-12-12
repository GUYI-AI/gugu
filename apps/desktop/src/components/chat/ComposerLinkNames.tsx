import { useCallback, type ReactNode } from 'react'
import { PromptLinkResolverContext, type PromptLinkResolver } from '@gugu/session-ui/react/components'
import { useChatStoreReader } from '../../store/chatContext'
import { isLinkNameReader, readName, unavailableName } from './composerLinkNamesModel'
/** Editable links may ask for names, never follow a target or apply a user mention. */
export function ComposerLinkNames({ account, children }: { account: string; children: ReactNode }) {
  const getStore = useChatStoreReader()
  const resolve = useCallback<PromptLinkResolver>(async (link, chat, signal) => {
    if (!isLinkNameReader(account)) return null
    const name = await readName(account, getStore, link, chat, signal).catch(() => unavailableName(link.target))
    return isLinkNameReader(account) ? name : null
  }, [account, getStore])
  return <PromptLinkResolverContext.Provider value={resolve}>{children}</PromptLinkResolverContext.Provider>
}
