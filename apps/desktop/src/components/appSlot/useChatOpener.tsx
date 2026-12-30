import type { TabOpenIntent } from '@shared/view-state'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { FilePlace } from '@gugu/core/shared/ui/guguLink'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useMobileShell } from '../../hooks/useMobileShell'
import { chatDb } from '../../lib/supabase'
import { rendererLogger } from '../../lib/log'
import { OpenSuperseded } from '../../lib/guguLinks'
import { UI_EVENTS } from '../../lib/uiEvents'
import { opensInImageViewer } from '../../lib/imageViewer'
import { openAttachmentImages } from '../../lib/attachmentBytes'
import { fetchInstalledApps, peekInstalledApps, WORKSPACE_APP_ID, type InstalledApps } from '../../session/renderer/features/apps/installed-apps'
import { APP_OPEN_WITH_EVENT, type AppOpenWithDetail } from '../../session/shared/extensions/app-runtime-protocol'
import { displayNameOf } from '../../session/shared/extensions/file-openers'
import type { ErrorDetail } from '../../session/shared/extensions/bridge-protocol'
import { folderItem, isWaitingItem, waitingItem, type PanelItem } from '../../session/renderer/features/chats/chat-tabs/chat-panel-item'
import { openPanelItem, panelTabsOf, chatPaneOf, takeChatAsk, peekChatAsk, askedOnSessionPage, noteAsk, type ChatFileOpenReceipt, type ChatOpenAsk } from '../../session/renderer/features/chats/chat-tabs/chat-layouts'
import { translateSessionMessage } from '../../session/renderer/localization/locale-store'
import { Button } from '../ui/Button'
import { Sheet } from '../ui/Sheet'
import { appsHere } from './appsHere'
import { HERE_HOST } from './hereHost'
import { tellFilePlace } from '../preview/file-place'
import { OpenWithPick } from './OpenWithPick'

const log = rendererLogger('app-slot/group')

/** How an open came: the tab whose page asked (its 上一页), and what closing it hands back (a link's message). `at`: the
 *  place a link named, for the host's preview (an App that opens the file is told by main, `groupFileOpener`). */
type OpenFrom = { message?: MessageItem; restore?: () => void; from?: string; intent?: TabOpenIntent; at?: FilePlace; wait?: string }

/**
 * A file the person opened beside a chat (every way in ends here: the folder's list, a link, a card, 「用 X 打开」), kept
 * for them in the database (gugu-supabase 20261017002319) — so what they opened last is the same on every device, and an
 * App's `files.recent` reads it. An App reading a file again, or an agent working a page, is not the person opening it.
 */
function noteOpened(itemId: string): void {
  void import('../../lib/fileAccess').then(async ({ localFileRevision }) => {
    if (await localFileRevision(itemId)) return
    const { error } = await chatDb.rpc('workspace_note_open', { p_item_id: itemId })
    if (error) throw new Error(error.message)
  }).catch((error: unknown) => log.warn({ itemId, error: String(error) }, 'the open was not kept for 最近打开'))
}

/**
 * The chat on screen answers what was asked of it, every way in (`askChat`: an App, a link's file, a page's
 * `files.openWith`): taken now, or as soon as this chat is the one shown. What opens it is found here — the App that
 * claims the file, the one kept for its kind (「始终用它」), or the person picks — and it opens as a tab beside the chat
 * (`openPanelItem`). The pick, an App's several files and a file that cannot open are said over the chat (`overlay`).
 */
export function useChatOpener(chatId: string | null, onShow?: (chatId: string, tabId: string) => void | Promise<void>, canTake?: (ask: ChatOpenAsk) => boolean, resourceChatId = chatId): { overlay: ReactNode; openWith: (detail: AppOpenWithDetail, from?: string) => void } {
  const { t } = useTranslation('messaging')
  const mobile = useMobileShell()
  const asking = useRef(0)
  const receipts = useRef(new Set<ChatFileOpenReceipt>())
  const canTakeRef = useRef(canTake)
  canTakeRef.current = canTake
  const [prompt, setPrompt] = useState<(AppOpenWithDetail & OpenFrom) | null>(null)
  /** 摩擦单 F51: the files of the App whose card was opened, when there are several. */
  const [appFiles, setAppFiles] = useState<{ chatId: string; appName: string; from: OpenFrom; files: { itemId: string; displayName: string }[] } | null>(null)
  /** Why a file asked for could not be opened (gone, or not this group's): said here, not a click that does nothing. */
  // Why it did not open (main's log has it); `refusal`: a folder rule of the chat refused it (its words and line).
  const [unopened, setUnopened] = useState<{ why: string; refusal?: ErrorDetail } | null>(null)
  useEffect(() => {
    setPrompt(null)
    setAppFiles(null)
    setUnopened(null)
  }, [chatId])

  const show = useCallback(async (target: string, item: PanelItem, from: OpenFrom) => {
    const shown = { ...item, ...(from.message ? { message: from.message } : {}) }
    // A pending message is not tab state: neither JSON nor structured-clone snapshots carry it.
    if (item.takeOpening) Object.defineProperty(shown, 'takeOpening', { get: () => item.takeOpening, enumerable: false })
    const tabId = openPanelItem(target, shown, { intent: from.intent ?? 'navigate', ...(from.from ? { from: from.from } : {}), ...(from.restore ? { restore: from.restore } : {}), ...(from.wait ? { wait: from.wait } : {}) })
    if (!tabId) throw new Error('The file panel could not be opened')
    await onShow?.(target, tabId)
    if (item.itemId && !isWaitingItem(item)) noteOpened(item.itemId)
  }, [onShow])

  // The file asked last is the one opened: a pill clicked, then another (or a file in an App's list), before the first's
  // answer is back — whichever answer comes last, the chat ends on the later ask (#7257). Each ask takes the next number.
  const openResolved = useCallback(
    async (detail: AppOpenWithDetail, from: OpenFrom = {}) => {
      if (!chatId || (detail.chatId !== chatId && detail.chatId !== resourceChatId)) throw new Error('The file belongs to a different conversation')
      from = { ...from, from: detail.from ?? from.from, intent: detail.intent ?? from.intent, ...(detail.wait ? { wait: detail.wait } : {}) }
      if (from.from && detail.viewState) chatPaneOf(chatId, from.from)?.setPageViewState(from.from, detail.viewState)
      if (detail.choice.kind === 'none') {
        // An image opens over the chat in the shared viewer, whoever asked and however (a tab asked for too) — a link, a
        // card, an App's page (whose images it pages through, `among`); the page under it stays as it was.
        if (opensInImageViewer(detail.name, detail.file.contentType)) {
          const clicked = { itemId: detail.itemId, name: detail.name, contentType: detail.file.contentType }
          const images = detail.among?.length ? detail.among : [clicked]
          await openAttachmentImages(images, Math.max(0, images.findIndex((image) => image.itemId === detail.itemId)), from.message ? { chatId: from.message.chat_id, messageId: from.message.id } : { chatId: detail.chatId }, detail.origin)
          noteOpened(detail.itemId)
          return
        }
        if (from.at) tellFilePlace(detail.itemId, from.at)
        return show(chatId, { kind: null, itemId: detail.itemId, title: detail.name, typedName: detail.typedName,
          preview: { kind: 'file', document: detail.file.document, fileName: detail.name, mimeType: detail.file.contentType, sizeBytes: detail.file.size, source: { kind: 'item', itemId: detail.itemId } } }, from)
      }
      if (detail.choice.kind === 'one') {
        const { candidate } = detail.choice
        let opening = detail.opening
        delete detail.opening
        const takeOpening = () => { const taken = opening; opening = undefined; return taken }
        return show(chatId, { kind: candidate.tabKind, itemId: detail.itemId, title: displayNameOf(detail.name, candidate.suffix), fileName: detail.name, typedName: detail.typedName, takeOpening }, from)
      }
      setPrompt({ ...detail, ...from, chatId })
    },
    [chatId, resourceChatId, show],
  )
  /**
   * An App asked for a file (its list's click, `files.openWith`), resolved by its host. A file of another chat goes to
   * the chat shell, which brings that chat up and hands it to that chat (MainLayout).
   */
  const openWith = useCallback(
    (detail: AppOpenWithDetail, from?: string) => {
      // A file of this chat's folder (a topic's: its source's) opens here, where the page asked (`chatShowingFile`).
      if (detail.chatId !== chatId && detail.chatId !== resourceChatId) {
        window.dispatchEvent(new CustomEvent<AppOpenWithDetail>(APP_OPEN_WITH_EVENT, { detail }))
        return
      }
      // The person asked this chat for it (an App's page beside it): a link still waiting on its host gives way (`noteAsk`).
      noteAsk(chatId ?? detail.chatId)
      asking.current += 1
      void Promise.resolve(openResolved(detail, from ? { from } : {})).catch((error: unknown) => setUnopened({ why: String(error) }))
    },
    [chatId, resourceChatId, openResolved],
  )
  const openGroupFile = useCallback(
    // One of an App's files in this chat, picked from its list: a failure is said here, over the chat.
    async (itemId: string, from: OpenFrom = {}) => {
      if (!appsHere || !chatId) return
      noteAsk(chatId)
      const asked = ++asking.current
      setUnopened(null)
      try {
        const result = await appsHere.groupFileOpener({ chatId: resourceChatId ?? chatId, itemId })
        if (asked !== asking.current) return
        if (!result.success || !result.data) throw new Error(result.error || 'no answer')
        setAppFiles(null)
        await openResolved(result.data, from)
      } catch (error) {
        if (asked === asking.current) setUnopened({ why: String(error) || 'no answer' })
      }
    },
    [chatId, resourceChatId, openResolved],
  )

  useEffect(() => {
    if (!chatId) return undefined
    let live = true
    const pendingReceipts = receipts.current
    const take = () => {
      // A chat's openers share its asks: whose this one is is read before it is taken. A file asked on a session page is
      // that page's (its resource host, `canTake`); a chat's own panel leaves it.
      const peeked = peekChatAsk(chatId)
      if (!peeked || (!appsHere && !('preview' in peeked)) || (canTakeRef.current ? !canTakeRef.current(peeked) : askedOnSessionPage(peeked))) return
      const ask = takeChatAsk(chatId)
      if (!ask) return
      for (const receipt of receipts.current) receipt.reject(new OpenSuperseded())
      receipts.current.clear()
      // A page beside the chat asked: the tab on screen is the 上一页 of what it opens (owner 10-24).
      const source = 'from' in ask ? ask.from : undefined
      // Asked before its host answered: its waiting page now — or, the file open here already, that tab in front.
      if ('waiting' in ask) {
        const { waitId, itemId, fileName, message, from, intent } = ask.waiting
        const open = panelTabsOf(chatId).find((tab) => tab.item.itemId === itemId)
        if (open) {
          openPanelItem(chatId, open.item, { ...(from ? { from } : {}), intent: 'navigate' })
          void Promise.resolve(onShow?.(chatId, open.tabId)).catch((error: unknown) => log.warn({ error: String(error) }, 'the open file could not be shown'))
        } else void show(chatId, waitingItem(itemId, fileName || translateSessionMessage('session.loading'), waitId, message), { ...(message ? { message } : {}), ...(from ? { from } : {}), ...(intent ? { intent } : {}) })
          .catch((error: unknown) => log.warn({ error: String(error) }, 'the waiting page could not be shown'))
        return
      }
      if ('preview' in ask) {
        asking.current += 1
        const { preview, message } = ask
        void show(chatId, { kind: null, preview, title: preview.fileName, ...(preview.source.kind === 'item' ? { itemId: preview.source.itemId } : {}) }, message ? { message } : {})
          .catch((error: unknown) => setUnopened({ why: String(error) }))
        return
      }
      if ('itemId' in ask) {
        if (ask.receipt) receipts.current.add(ask.receipt)
        const from: OpenFrom = { ...(ask.message ? { message: ask.message } : {}), ...(ask.restore ? { restore: ask.restore } : {}), ...(source ? { from: source } : {}), ...(ask.at ? { at: ask.at } : {}) }
        // Its host resolved it already (who opens it, or among which to ask): opened as it said — a file of another chat
        // goes to the chat shell, which brings that chat up (MainLayout).
        if (ask.opener.chatId !== chatId) {
          if (ask.receipt) {
            ask.receipt.reject(new Error('The file belongs to a different conversation'))
            receipts.current.delete(ask.receipt)
          } else window.dispatchEvent(new CustomEvent<AppOpenWithDetail>(APP_OPEN_WITH_EVENT, { detail: ask.opener }))
        } else {
          asking.current += 1
          void Promise.resolve(openResolved(ask.opener, from)).then(() => ask.receipt?.resolve(), (error: unknown) => { if (!ask.receipt) setUnopened({ why: String(error) }); ask.receipt?.reject(error) }).finally(() => { if (ask.receipt) receipts.current.delete(ask.receipt) })
        }
        return
      }
      // 「在本群打开」(app-redesign §5), the folder too: what the App opens here is found first, so that one already open is
      // the tab shown (owner 10-24) — the file it names in this chat (`chatFile`), its own page, or where its files are.
      const asked = ++asking.current
      const from: OpenFrom = ask.from ? { from: ask.from } : {}
      setPrompt(null)
      setUnopened(null)
      setAppFiles(null)
      if (ask.app === WORKSPACE_APP_ID) {
        void Promise.resolve(show(chatId, folderItem(), from)).catch((error: unknown) => setUnopened({ why: String(error) }))
        return
      }
      // Decided on what is installed here once known (❌ "no such page" while unknown).
      const decide = (installed: InstalledApps) => {
        if (!live || asked !== asking.current) return
        const page = ask.tab ? installed.allTabContributions.find((entry) => entry.kind === `${ask.app}.${ask.tab}`) : installed.mainTabOf(ask.app)
        // A link naming the App's own page asks the same as its card's 「打开」: the file already open here is the tab shown, not a second one.
        if (ask.tab && !page) {
          setUnopened({ why: `${installed.appName(ask.app) ?? ask.app} has no page named ${ask.tab}` })
          return
        }
        const main = installed.mainTabOf(ask.app)
        const namesFile = (!ask.tab || page?.kind === main?.kind) && installed.isEnabled(ask.app) && installed.manifestFor(ask.app)?.contributes.tabs.some((tab) => tab.chatFile)
        if (page?.enabled && !namesFile) {
          void Promise.resolve(show(chatId, { kind: page.kind, title: page.title }, from)).catch((error: unknown) => setUnopened({ why: String(error) }))
          return
        }
        void appsHere!.appInChat({ chatId: resourceChatId ?? chatId, extensionId: ask.app }).then((result) => {
          if (!live || asked !== asking.current) return
          if (!result.success || !result.data) setUnopened({ why: result.error || 'no answer', ...(result.detail?.reason === 'folder-rule' ? { refusal: result.detail } : {}) })
          else if ('open' in result.data) void Promise.resolve(openResolved(result.data.open, from)).catch((error: unknown) => setUnopened({ why: String(error) }))
          // One opens; several, or none yet, are said in the same sheet — a click never comes to nothing.
          else if (result.data.files.length === 1) void openGroupFile(result.data.files[0]!.itemId, from)
          else setAppFiles({ chatId, from, appName: installed.appName(ask.app) ?? ask.app, files: result.data.files })
        })
      }
      const known = peekInstalledApps(HERE_HOST!)
      if (known) decide(known)
      else void fetchInstalledApps(HERE_HOST!).then(decide, (error: unknown) => { if (live && asked === asking.current) setUnopened({ why: String(error) }) })
    }
    take()
    window.addEventListener(UI_EVENTS.chatAsked, take)
    return () => {
      live = false
      ++asking.current
      for (const receipt of pendingReceipts) receipt.reject(new Error('The file opener was closed'))
      pendingReceipts.clear()
      window.removeEventListener(UI_EVENTS.chatAsked, take)
    }
  }, [chatId, resourceChatId, onShow, openGroupFile, openResolved, show])

  const content = chatId && (prompt?.choice.kind === 'choose' || unopened || (appFiles && appFiles.chatId === chatId)) ? (
    <div className="flex flex-col gap-3 !p-4" data-testid="group-app-open-with-sheet">
      {unopened ? (
        <div className="flex items-center gap-2 text-[length:var(--font-caption)] text-[var(--danger-fg)]" data-testid="group-app-slot-unopened">
          {/* Why is in main's log; the person reads what can be the case here, or the folder rule that refused it in the words the Files App says it. */}
          <span className="min-w-0 flex-1">{unopened.refusal
            ? t('chatArea.openWith.folderRule', { said: unopened.refusal.message ?? unopened.refusal.rule ?? '', line: unopened.refusal.line ?? '' })
            : t('chatArea.openWith.fileUnavailable')}</span>
          <Button size="sm" variant="ghost" onClick={() => setUnopened(null)}>{t('common.close')}</Button>
        </div>
      ) : null}
      {appFiles && appFiles.chatId === chatId ? (
        <div className="flex flex-col items-stretch gap-1" data-testid="group-app-slot-app-files">
          <div className="text-[length:var(--font-caption)] text-[var(--text-secondary)]">{t(appFiles.files.length > 0 ? 'chatArea.openWith.appFiles' : 'chatArea.openWith.noAppFiles', { name: appFiles.appName })}</div>
          {appFiles.files.map((file) => (
            <Button key={file.itemId} size="sm" variant="ghost" className="justify-start" data-app-file={file.itemId} onClick={() => void openGroupFile(file.itemId, appFiles.from)}>
              {file.displayName}
            </Button>
          ))}
          <Button size="sm" variant="ghost" onClick={() => setAppFiles(null)}>{t('common.cancel')}</Button>
        </div>
      ) : null}
      {prompt && prompt.choice.kind === 'choose' ? (
        <OpenWithPick
          detail={{ ...prompt, choice: prompt.choice }}
          onCancel={() => setPrompt(null)}
          onPick={(candidate) => {
            setPrompt(null)
            void Promise.resolve(show(prompt.chatId, { kind: candidate.tabKind, itemId: prompt.itemId, title: displayNameOf(prompt.name, candidate.suffix), fileName: prompt.name, typedName: prompt.typedName }, prompt)).catch((error: unknown) => setUnopened({ why: String(error) }))
          }}
        />
      ) : null}
    </div>
  ) : null
  // A phone's folder/App fills the screen: the pick belongs above that page, in the shared Back stack.
  const overlay = !content ? null : mobile ? (
    <Sheet mobileFitContent onClose={() => { setPrompt(null); setAppFiles(null); setUnopened(null) }}>{content}</Sheet>
  ) : (
    <div className="absolute inset-x-0 top-0 z-30 border-b border-[var(--border)] bg-[var(--bg)] shadow-lift">{content}</div>
  )

  return { overlay, openWith }
}
