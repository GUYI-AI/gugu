import type { MessageOperation } from '@/lib/interactionPolicy'
import type { TFunction } from 'i18next'
import { AppWindow, Copy, Download, ExternalLink, FolderOpen, GitFork, Image, MessageSquare, Pencil, Reply, Share, ShieldAlert, SquareCheck, Star, TextCursorInput, Trash, type IconComponent } from '@/lib/icons'
import { REVEAL_LABEL_KEY } from '@renderer/lib/local-file-actions'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { confirmDanger } from '../../lib/confirmDanger'

/**
 * What the menu is about (@@@menu-target, `messageMenuTarget`): the message (default), the words picked, a link, or a file —
 * a picture's own rows, and on a phone a picture with no words, whose press is also its message's only menu.
 */
export type MessageMenuAbout = 'message' | 'selection' | 'link' | 'file' | 'image' | 'image-only'

export type MessageActionTarget = {
  fileSource?: import('@gugu/core/shared/ui/attachmentModels').AttachmentSource
  about?: MessageMenuAbout
  isRetracted: boolean
  content: string | null
  change?: MessageOperation
  recall?: MessageOperation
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
  folderKind?: 'group' | 'chat'
  onShowInFolder?: () => void
  /** 提供则有「多选」;不提供则隐藏。 */
  onSelect?: () => void
  /** Somebody else's chat message: report it. */
  onReport?: () => void
  /** 提供则有「开话题」;话题里不提供(单层不嵌套)。 */
  onOpenTopic?: () => void
  /** The task timeline: quote the whole message into its composer as markdown. */
  onQuoteToComposer?: () => void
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
export function messageActionItems(target: MessageActionTarget, t: TFunction<'messaging'>): MessageActionItem[] {
  // A file's or a picture's menu acts on the file: it has content though its message has no words (a task's upload).
  const hasContent = (!!target.content || FILE_ABOUTS.has(target.about)) && !target.isRetracted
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
  // A link's rows are what its click cannot do (its click opens it): the system browser, the default app, Finder, copy.
  const path = target.linkKind === 'path'
  add('openLinkSystem', ExternalLink, target.onOpenLinkSystem, needsMessage)
  add('openLinkWithApp', AppWindow, target.onOpenLinkWithApp, needsMessage, translateSessionMessage('transcript.outputMenu.app'))
  add('revealLink', FolderOpen, target.onRevealLink, needsMessage, translateSessionMessage(REVEAL_LABEL_KEY))
  add('copyLink', Copy, target.onCopyLink, needsMessage, path ? translateSessionMessage('session.copyPath') : t('message.actions.copyLink'))
  add('forward', Share, target.onForward, needsContent)
  if (target.onStar) add(target.starred ? 'unstar' : 'star', Star, () => target.onStar!(!target.starred), { disabled: target.isRetracted || target.starred == null })
  add('openTopic', MessageSquare, target.onOpenTopic, needsMessage)
  add('download', Download, target.onDownload, needsMessage, t('chatArea.filePreview.download'))
  add('saveSticker', Image, target.onSaveSticker, needsMessage)
  add('showInFolder', FolderOpen, target.isRetracted ? undefined : target.onShowInFolder, {}, target.folderKind === 'chat' ? t('chatArea.filePreview.showInChatFolder') : t('chatArea.filePreview.showInFolder'))
  if (target.change) add('change', Pencil, target.change.run, needsContent, target.change.label)
  if (target.recall) add('recall', Trash, target.recall.run, more, target.recall.label)
  add('editMessage', Pencil, target.onEditMessage)
  add('forkTask', GitFork, target.onForkSession, more)
  add('select', SquareCheck, target.onSelect, more)
  add('report', ShieldAlert, target.onReport, more)
  // All message menus share the same device-local delete confirmation.
  if (target.onDelete) add('delete', Trash, () => {
    void confirmDanger({ title: t('message.actions.deleteTitle'), description: t('message.actions.deleteConfirm'), confirmLabel: t('message.actions.delete') })
      .then(ok => { if (ok) target.onDelete!() })
  }, { ...more, danger: true })
  // Each target has its own rows; each row (eligibility, label and handler) is still the one message action above.
  if (!target.about || target.about === 'message') return items
  return ABOUT_ROWS[target.about].flatMap(key => items.find(item => item.key === (key === 'star' && target.starred ? 'unstar' : key)) ?? [])
}

/**
 * The rows of a menu about the words, a link (Chrome, Finder, VS Code: only the link's own), a file or a picture. A menu
 * holds only what a click cannot do: a click opens a link or a file, so neither menu has an Open row.
 */
const FILE_ABOUTS: ReadonlySet<MessageMenuAbout | undefined> = new Set(['file', 'image', 'image-only'])

const ABOUT_ROWS: Record<Exclude<MessageMenuAbout, 'message'>, readonly string[]> = {
  selection: ['copy', 'quoteSelection', 'quoteToComposer', 'comment'],
  link: ['openLinkSystem', 'openLinkWithApp', 'revealLink', 'copyLink'],
  // A file's rows are the same in a chat and a task; Reply or Quote is the conversation's own way to answer it.
  file: ['showInFolder', 'reply', 'quoteToComposer', 'forward', 'change', 'download'],
  image: ['showInFolder', 'reply', 'quoteToComposer', 'forward', 'change', 'copy', 'download', 'saveSticker'],
  'image-only': ['reply', 'quoteToComposer', 'forward', 'change', 'copy', 'download', 'saveSticker', 'star', 'openTopic', 'select', 'report', 'delete'],
}
