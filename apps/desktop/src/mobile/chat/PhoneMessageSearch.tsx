import { useState } from 'react'
import { Clock, LinkPhone } from '@/lib/icons'
import { useShellTabStore } from '@/lib/shellTab'
import { useTranslation } from 'react-i18next'
import { Sheet } from '@/components/ui/Sheet'
import { sessionSkinClassName } from '@/components/sessionpage/sessionSkin'
import { useTheme } from '@/store/theme'
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider'
import { GlobalSearch } from '@/session/renderer/features/global-search/global-search'
import { searchFromShortcut, useSearchSession } from '@/session/renderer/features/global-search/search-session'
import '@/session/renderer/index.css'
import { useMobileShell } from '@/hooks/useMobileShell'
import './phone-message-search.css'

/**
 * 手机壳,以及没有会话页(任务工作区)的地方,搜索面板挂在这里:桌面那个搜索面板,手机上全屏。它接
 * app.searchPanel,所以每个入口(会话列表最后一行、会话里的「搜索聊天记录」、⌘F、「查找 TA 的消息」)都只调
 * openGlobalSearch。这里没有本机任务,所以只搜聊天;样式靠会话页的皮肤类,与手机应用市场的商品页同一种挂法。
 */
export function PhoneMessageSearch() {
  const mobile = useMobileShell()
  const { t } = useTranslation('messaging')
  const [open, setOpen] = useState(false)
  useCommandProvider({ scopeId: 'app', surface: 'shell', getCommands: () => [
    { id: 'app.searchPanel', execute: () => setOpen(true) },
    { id: 'app.globalSearch', execute: () => searchFromShortcut(null) },
  ] })
  const close = () => setOpen(false)
  const shellTab = useShellTabStore()
  // A result opens its conversation over this panel: back from there reopens it as it was left (@@@phone-chat-trail).
  const leave = () => { shellTab.searchLeft(); close() }
  return (
    <Sheet open={open} onClose={close} fullScreenMobile testId="phone-message-search" ariaLabel={t('chatList.searchMessagesTitle')}>
      {open ? <PhoneSearchContent mobile={mobile} onClose={close} onOpen={leave} /> : null}
    </Sheet>
  )
}

function PhoneSearchContent({ mobile, onClose, onOpen }: { mobile: boolean; onClose: () => void; onOpen: () => void }) {
  const { theme } = useTheme()
  const { chips } = useSearchSession()
  const inConversation = chips.some(chip => chip.kind === 'in')
  return <div className={`${sessionSkinClassName(theme)} h-full`}
    data-phone-message-search={mobile ? '' : undefined} data-phone-conversation-search={mobile && inConversation ? '' : undefined}>
    <GlobalSearch sessions={false} onClose={onClose} onOpen={onOpen} rootLinkIcon={mobile ? LinkPhone : undefined} rootRecentIcon={mobile ? Clock : undefined} />
  </div>
}
