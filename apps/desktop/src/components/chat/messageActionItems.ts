import type { TFunction } from 'i18next'
import { AppWindow, Copy, Download, ExternalLink, File, FolderOpen, GitFork, Image, Globe, MessageSquare, Pencil, Reply, Share, SquareCheck, Star, TextCursorInput, Trash, type IconComponent } from '@/lib/icons'
import { REVEAL_LABEL_KEY } from '@renderer/lib/local-file-actions'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { confirmDanger } from '../../lib/confirmDanger'

export type AttachmentMenu = 'file' | 'image' | 'image-only'

export type MessageActionTarget = {
  attachmentMenu?: AttachmentMenu
  isRetracted: boolean
  content: string | null
  /** Limit the menu to handlers for the captured text selection. */
  hasSelection?: boolean
  onReply?: () => void
  /** Quote the selected words: a reply to the message that carries only them. */
  onQuoteSelection?: () => void
  /** Comment on the selected words: the small box at the selection, into the conversation's draft (selection-line.tsx). */
  onCommentSelection?: () => void
  onCopy?: (content?: string) => void
  /** 手机才有:收起菜单,在气泡上原地选字(手机长按就是菜单,平时气泡不能选字)。 */
  onSelectText?: () => void
  /** The link under the pointer (@@@link-menu): a web page, a file named by its path, or another link (a chat's file, a message). */
  linkKind?: 'web' | 'path' | 'other'
  onCopyLink?: () => void
  /** The link's own click: in Gugu's browser for a web link, in the side panel for a file. */
  onOpenLink?: () => void
  /** A web link in the system browser. */
  onOpenLinkSystem?: () => void
  /** A linked file of this computer in its default app. */
  onOpenLinkWithApp?: () => void
  /** A linked file of this computer shown in Finder / Explorer / the file manager. */
  onRevealLink?: () => void
  onForward?: () => void
  /** A chat message a person can star: null while whether it is starred is being read. */
  starred?: boolean | null
  onStar?: (starred: boolean) => void
  onDelete?: () => void
  onDownload?: () => void
  onSaveSticker?: () => void
  /** A chat folder's file, opened in its tab: the folder it is in, with it picked. */
  onShowInFolder?: () => void
  /** 提供则有「多选」;不提供则隐藏。 */
  onSelect?: () => void
  /** 提供则有「开话题」;话题里不提供(单层不嵌套)。 */
  onOpenTopic?: () => void
  /** The task timeline: quote the whole message into its composer as markdown. */
  onQuoteToComposer?: () => void
  /** The task timeline: open the file this message carries, the way its card opens it. */
  onOpenFile?: () => void
  /** The task timeline: edit one's own message and resend from there. */
  onEditMessage?: () => void
  /** The task timeline: fork this whole task. */
  onForkSession?: () => void
}

export type MessageActionItem = {
  key: string
  icon: IconComponent
  label: string
  onSelect?: () => void
  disabled?: boolean
  danger?: boolean
  /** 收进「更多」:桌面菜单的子菜单,手机长按格子里的「更多」那一格。 */
  fold?: true
}

/** 一条消息能做的事。右键 / ⋯ / 长按 / 文件预览共用,按提供的 handler 取适合当前场景的动作。 */
export function messageActionItems(input: MessageActionTarget, t: TFunction<'messaging'>): MessageActionItem[] {
  // A selection is copied, quoted (only the words picked) or commented on: 复制 · 引用 · 评论.
  const target: MessageActionTarget = input.hasSelection ? {
    isRetracted: input.isRetracted, content: input.content,
    onCopy: input.onCopy, onQuoteSelection: input.onQuoteSelection, onQuoteToComposer: input.onQuoteToComposer, onCommentSelection: input.onCommentSelection,
    linkKind: input.linkKind, onCopyLink: input.onCopyLink, onOpenLink: input.onOpenLink, onOpenLinkSystem: input.onOpenLinkSystem,
    onOpenLinkWithApp: input.onOpenLinkWithApp, onRevealLink: input.onRevealLink,
  } : input
  const hasContent = !!target.content && !target.isRetracted
  const items: MessageActionItem[] = []
  const add = (key: string, icon: IconComponent, onSelect?: () => void,
    flags: Pick<MessageActionItem, 'disabled' | 'danger' | 'fold'> = {}, label = t(`message.actions.${key}`)) => {
    if (onSelect) items.push({ key, icon, label, onSelect, ...flags })
  }
  const needsMessage = { disabled: target.isRetracted }
  const needsContent = { disabled: !hasContent }
  const more = { fold: true } as const

  // @@@menu-order: keep frequent actions in place when a selection or link adds its own rows.
  add('reply', Reply, target.onReply, needsMessage)
  add('copy', Copy, target.onCopy, needsContent)
  add('quoteSelection', Reply, target.onQuoteSelection, needsMessage, t('message.actions.quoteToComposer'))
  add('quoteToComposer', Reply, target.onQuoteToComposer, needsContent)
  add('comment', MessageSquare, target.onCommentSelection, needsMessage)
  add('selectText', TextCursorInput, target.onSelectText, needsContent)
  // The link actions use the same order as the standalone link menu; a file's are the attachment card's (opened-output-menu).
  const web = target.linkKind === 'web', path = target.linkKind === 'path'
  add('openLink', web ? Globe : File, target.onOpenLink, needsMessage, t(web ? 'message.actions.openLink' : 'message.actions.openFile'))
  add('openLinkSystem', ExternalLink, target.onOpenLinkSystem, needsMessage)
  add('openLinkWithApp', AppWindow, target.onOpenLinkWithApp, needsMessage, translateSessionMessage('transcript.outputMenu.app'))
  add('revealLink', FolderOpen, target.onRevealLink, needsMessage, translateSessionMessage(REVEAL_LABEL_KEY))
  add('copyLink', Copy, target.onCopyLink, needsMessage, path ? translateSessionMessage('session.copyPath') : t('message.actions.copyLink'))
  add('forward', Share, target.onForward, needsContent)
  if (target.onStar) add(target.starred ? 'unstar' : 'star', Star, () => target.onStar!(!target.starred), { disabled: target.isRetracted || target.starred == null })
  add('openTopic', MessageSquare, target.onOpenTopic, needsMessage)
  // Opening or saving a file is often why its message menu was opened. Keep both actions visible.
  add('openFile', ExternalLink, target.onOpenFile, needsMessage)
  add('download', Download, target.onDownload, needsMessage, t('chatArea.filePreview.download'))
  add('saveSticker', Image, target.onSaveSticker, needsMessage)
  add('showInFolder', FolderOpen, target.onShowInFolder, {}, t('chatArea.filePreview.showInFolder'))
  add('editMessage', Pencil, target.onEditMessage)
  add('forkTask', GitFork, target.onForkSession, more)
  add('select', SquareCheck, target.onSelect, more)
  // All message menus share the same device-local delete confirmation.
  if (target.onDelete) add('delete', Trash, () => {
    void confirmDanger({ title: t('message.actions.deleteTitle'), description: t('message.actions.deleteConfirm'), confirmLabel: t('message.actions.delete') })
      .then(ok => { if (ok) target.onDelete!() })
  }, { ...more, danger: true })
  if (!target.attachmentMenu) return items
  // The attachment has a smaller menu, but each row (eligibility, label and handler) is the same message action.
  const keys = target.attachmentMenu === 'file' ? ['reply', 'forward', 'download']
    : ['reply', 'forward', 'copy', 'download', 'saveSticker']
  if (target.attachmentMenu === 'image-only') keys.push(target.starred ? 'unstar' : 'star', 'openTopic', 'select', 'delete')
  return keys.flatMap(key => items.find(item => item.key === key) ?? [])
}
