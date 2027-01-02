import { loadOnce } from '@/lib/loadOnce'
import { memoizeByReference } from '@/lib/memoizeByReference'
import { sameShallow } from '@/lib/selectStore'
import { lazy, Suspense, memo, use, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type MouseEvent, type ReactNode } from 'react'
import { rendererLogger } from '@/lib/log'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { Element as HastElement, ElementContent, Root } from 'hast'
import type { PluggableList } from 'unified'
import 'katex/dist/katex.min.css'
import '@gugu/session-shared/markdown.css'
import './markdownPicture.css'
import { type MarkdownTrust, hookLinkIconFallback, rehypeLinkIcons } from '@gugu/session-shared/markdown/dialect'
import { documentToHtml } from '@gugu/session-chat-ui/markdown-html'
import { highlightCodeBlocks } from '@gugu/session-chat-ui/highlight'
import { showZoomRatio } from '@/components/preview/file-content-zoom'
import { drawFigures, layFigures, type FigureHost } from '@gugu/session-chat-ui/markdown-figures'
import { copyCodeOnClick } from '@gugu/session-chat-ui/markdown-code-copy'
import { openDiagramViewer } from '@/lib/imageViewer'
import { htmlRenderPageServer } from '../preview/html-render-page'
import { SurfaceShownContext } from '@/lib/retainedSurface'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { parseGroupFileLink } from '@gugu/core/shared/ui/guguLink'
import { publicWebUrl } from '@gugu/core/shared/publicWebHost'
import { filePictureKey, pictureBox, webPictureKey } from './pictureBox'
import { displayAgentReferences, isMentionMarkerUrl, mentionKind } from '../../lib/mentionMdast'
import { FILE_PILL_CLASS, hookFilePillCopy, rehypeGroupFilePills } from './filePills'
import { LINK_PILL_CLASS, linkPillTarget, rehypeLinkPills } from './linkPills'
import { rehypeWholeNames } from './wholeNames'
import { useAuth } from '../../store/auth'
import { useChatStore } from '../../store/chatContext'
import { ChatContext } from '../../store/chatStoreContext'
import { sendPageReply } from './pageReply'
import { MentionPill } from './MentionPill'
// Lazy: a link pill reads through the chat's readers (file metadata, messages, topics); Markdown itself stays free of them.
const LinkPill = lazy(() => import('./LinkPill').then(module => ({ default: module.LinkPill })))
import { GroupFileName } from './GroupFileName'
// Lazy for the same reason: a picture is drawn as the chat's attachments are, which render captions with Markdown.
const FilePicture = lazy(() => import('./MarkdownPicture').then(module => ({ default: module.FilePicture })))
const WebPicture = lazy(() => import('./MarkdownPicture').then(module => ({ default: module.WebPicture })))
import { revealMarkdownAnchor } from './revealAnchor'
import { besideLink } from '../../lib/guguLinks'
import { noteDeliveryOpened } from '../../lib/asks'
import { followMessageLink } from '../../lib/messages/followMessageLink'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { useOpenWebLink, type WebLinkClick } from '@/hooks/useOpenWebLink'
import { copyTextWithFeedback } from '@/lib/copyTextWithFeedback'
import { mayContainFluentEmoji, rehypeFluentEmojiText, revealDrawnStills, revealFluentStill } from '../chat/fluentEmojiText'
import '../chat/fluent-emoji.css'

export type MarkdownDensity = 'compact' | 'comfortable'

interface MarkdownProps {
  content: string
  /** Whose words these are — decides raw HTML, images and table controls (see the dialect). */
  trust: MarkdownTrust
  density?: MarkdownDensity
  hardBreaks?: boolean
  frontmatter?: boolean
  /** Chat: the render-model nonce that `useMentionRender` injected for @mentions backed by to_user_ids. */
  mentionMarker?: string
  /** Drawn on an accent-coloured surface (your own bubble): links take the text colour. */
  onAccent?: boolean
  /** Claim a link before the default web-link policy (pane, or system browser with Cmd/Ctrl). */
  onOpenLink?: (href: string, click: WebLinkClick) => boolean
  /** The message it is drawn in: a file link opens its waiting tab in that message's chat. */
  message?: MessageItem
  /** `document` trust: draws an image (a workspace-relative source must be resolved by the host). */
  renderImage?: (image: { src?: string; alt: string }) => ReactNode
  className?: string
  /** File previews only: project a selected DOM range back to its original source lines. */
  sourceLines?: boolean
  /** A chat message: its `msg:` / `session:` ids are pills, messages resolved in this chat (the dialect's messageChat). */
  messageChat?: string
  /** A phone bubble: file names and paths wrap whole. */
  wholeNames?: boolean
}

type HtmlInput = Pick<MarkdownProps, 'content' | 'trust' | 'hardBreaks' | 'frontmatter' | 'messageChat' | 'sourceLines' | 'mentionMarker' | 'wholeNames'> & { decorateEmoji: boolean }

function renderHtml({ content, trust, hardBreaks, frontmatter, messageChat, sourceLines, mentionMarker, decorateEmoji, wholeNames }: HtmlInput) {
  return documentToHtml(displayAgentReferences(content), { trust, hardBreaks, frontmatter, messageChat, sourceLines },
    [rehypeMemberMentions(mentionMarker), ...(trust === 'chat' ? CHAT_MARKS : DOCUMENT_MARKS),
      ...(decorateEmoji ? [rehypeFluentEmojiText] : []), ...(wholeNames ? [rehypeWholeNames] : [])])
}

// Returning to a chat remounts its rows. Keep only the sanitized string for a live message and
// its exact rendering inputs. The new view owns its links, pictures, figures and DOM.
const messageHtml = memoizeByReference((_message: MessageItem, input: HtmlInput) => renderHtml(input), sameShallow)

const EXTERNAL_LINK = /^(https?:|mailto:|tel:)/i

const SVG_FAILURE = { 'too-large': 'tooLarge', invalid: 'invalid', 'no-viewbox': 'noViewbox' } as const

// The surface's own marks on the sanitized tree. Link pills are a chat bubble's: documents and previews keep their links
// as written.
const CHAT_MARKS: PluggableList = [rehypeGroupFilePills, rehypeLinkPills, rehypeLinkIcons]
const DOCUMENT_MARKS: PluggableList = [rehypeGroupFilePills]

/**
 * Only this render's nonce is a mention (`span[data-mention]`, the bold name it always was, an agent's the same as a
 * person's, #68); any other `#ggm-*` (forged, stale) is the plain words it wraps.
 */
function rehypeMemberMentions(marker: string | undefined) {
  return () => (tree: Root) => {
    const visit = (parent: Root | HastElement) => {
      parent.children = (parent.children as ElementContent[]).flatMap((child): ElementContent[] => {
        if (child.type !== 'element') return [child]
        visit(child)
        const href = child.tagName === 'a' && typeof child.properties.href === 'string' ? child.properties.href : undefined
        if (!isMentionMarkerUrl(href)) return [child]
        const kind = mentionKind(href, marker)
        return kind ? [{ type: 'element', tagName: 'span', properties: { dataMention: kind === 'self' ? 'self' : 'true' }, children: child.children }] : child.children
      })
    }
    visit(tree)
  }
}

/**
 * A place in the painted HTML that a React component draws, because it reads the app's state: a link pill, a group
 * file's name, a picture. The element the pipeline wrote there is swapped for an empty host, which says what it stood
 * for (`dataset`).
 */
type Slot = { host: HTMLElement; kind: string; href: string; text: string }

function host(from: Element, data: { kind: string; href: string; text: string }): void {
  const made = document.createElement('span')
  Object.assign(made.dataset, { ggSlot: data.kind, href: data.href, text: data.text })
  from.replaceWith(made)
}

/** What is already a host stays one: a second pass finds the same slots, as long as nothing is drawn in them yet. */
function takeSlots(root: HTMLElement, { chat, pictures }: { chat: boolean; pictures: boolean }): Slot[] {
  for (const link of root.querySelectorAll<HTMLAnchorElement>(`a.${FILE_PILL_CLASS}, a.${LINK_PILL_CLASS}`)) {
    host(link, { kind: link.classList.contains(FILE_PILL_CLASS) ? 'file-pill' : 'link-pill', href: link.getAttribute('href') ?? '', text: link.textContent })
  }
  // A group file's link written in plain words (no element inside) reads as the file list reads that file (GroupFileName).
  for (const link of root.querySelectorAll<HTMLAnchorElement>('a[href^="gugu-file:"]:not(.gg-md-image)')) {
    if (!link.firstElementChild && parseGroupFileLink(link.getAttribute('href') ?? '')) host(link, { kind: 'file-name', href: link.getAttribute('href') ?? '', text: link.textContent })
  }
  for (const chip of root.querySelectorAll<HTMLAnchorElement>('a.gg-md-image[data-gg-image]')) {
    const src = chip.getAttribute('href') ?? ''
    if (pictures || (chat && (parseGroupFileLink(src) || publicWebUrl(src)))) host(chip, { kind: 'picture', href: src, text: chip.textContent === src ? '' : chip.textContent })
  }
  return [...root.querySelectorAll<HTMLElement>('[data-gg-slot]')].map((made) => ({ host: made, kind: made.dataset.ggSlot!, href: made.dataset.href!, text: made.dataset.text! }))
}

type Caches = ReturnType<typeof import('@gugu/session-chat-ui/caches').createSharedCaches>
let caches: Caches | null = null
const loadCaches = loadOnce(() => import('@gugu/session-chat-ui/caches').then(module => (caches = module.createSharedCaches())))
/**
 * Code is coloured and figures are drawn from the transcript's caches (highlights, drawn diagrams, the heights pages
 * reported); they stay out of the first chunk until a block needs them. Returns the undo of what it drew.
 */
function finish(root: HTMLElement, labels: FigureHost['labels'], reply: FigureHost['reply']): () => void {
  if (!root.querySelector('pre > code[class*="language-"]')) return () => undefined
  let undo = (): void => undefined
  let gone = false
  const run = (shared: Caches) => {
    if (gone) return
    highlightCodeBlocks(root, shared)
    undo = drawFigures(root, {
      labels,
      reply,
      peekMermaid: shared.peekMermaid,
      renderMermaid: shared.renderMermaid,
      pageHeight: shared.htmlRenderHeight,
      setPageHeight: shared.setHtmlRenderHeight,
      openLink: (url) => void (followMessageLink(url) || window.open(url, '_blank', 'noopener,noreferrer')),
      viewMermaid: (chart, drawn) => { const svg = shared.peekMermaid(chart); if (svg) openDiagramViewer(svg, drawn) },
      viewSvg: openDiagramViewer,
      showZoom: showZoomRatio,
      servePage: htmlRenderPageServer(),
    })
  }
  if (caches) run(caches)
  else {
    // Until the caches are here (the first block of the session) every box is already the size it opens at.
    layFigures(root, () => undefined, labels.svgFailed)
    void loadCaches().then(run, (error: unknown) => rendererLogger('markdown').error({ error }, 'Could not load code and diagram caches'))
  }
  return () => { gone = true; undo() }
}

/**
 * A chat link pill reads as the person reading: a file needs someone signed in, a chat or message a chat list read here.
 * Elsewhere (a document, a sample, the assistant's panels) the link stays the plain link, without loading the pill.
 */
function LinkPillGate({ plain, ...props }: { plain: ReactNode } & Omit<ComponentProps<typeof LinkPill>, 'accountId'>) {
  const { user } = useAuth()
  const { chatsRead } = useChatStore('chatsRead')
  const kind = linkPillTarget(props.href)?.kind
  if (!user || ((kind === 'chat' || kind === 'msg') && !chatsRead)) return <>{plain}</>
  return <Suspense fallback={plain}><LinkPill {...props} accountId={user.id} /></Suspense>
}

/**
 * The one markdown renderer of the React surfaces (chat, previews, documents, PR comments, extension notes): the shared
 * pipeline's sanitized HTML (`documentToHtml`, what an App page and the transcript paint), put in the page as it is.
 * Code is coloured and figures drawn in place by the code every surface shares (`finish`), links and copy buttons are
 * answered at the root, and the few pieces that read the app's state (link pills, pictures) are components drawn in the
 * places the HTML left for them (`takeSlots`).
 */
export const Markdown = memo(function Markdown({
  content,
  trust,
  density = 'compact',
  hardBreaks = false,
  frontmatter = false,
  mentionMarker,
  onAccent = false,
  onOpenLink,
  message,
  renderImage,
  className,
  sourceLines = false,
  messageChat,
  wholeNames = false,
}: MarkdownProps) {
  const { t } = useTranslation(['common', 'messaging'])
  const openWebLink = useOpenWebLink()
  const root = useRef<HTMLDivElement>(null)
  // None outside the app's chats: a page there has nothing to reply to.
  const chat = useContext(ChatContext)
  // Read when the reader confirms: a message updated in place must not redraw the pages in it.
  const replyTo = useRef({ chat, message })
  replyTo.current = { chat, message }
  const canReply = !!chat && !!message
  const [slots, setSlots] = useState<Slot[]>([])
  useEffect(() => hookFilePillCopy(), [])
  useEffect(() => hookLinkIconFallback(), [])

  // One object per HTML: React puts `__html` in the page again whenever the object is another one, which would drop the hosts.
  const decorateEmoji = trust === 'chat' && !!message && !sourceLines && mayContainFluentEmoji(content)
  const body = useMemo(() => {
    const input = { content, trust, hardBreaks, frontmatter, messageChat, sourceLines, mentionMarker, decorateEmoji, wholeNames }
    return message && trust === 'chat' ? messageHtml(message, input) : renderHtml(input)
  }, [message, content, trust, hardBreaks, frontmatter, messageChat, sourceLines, mentionMarker, decorateEmoji, wholeNames])
  const html = useMemo(() => ({ __html: body }), [body])
  // Only what `finish` draws waits for the screen. Words alone do not ask: a page that is covered or comes back would have
  // every message in it drawn again.
  const shown = html.__html.includes('language-') ? use(SurfaceShownContext) : true
  const pictures = !!renderImage
  // Before the first paint: the hosts are in place and their components drawn in the same frame as the words. Once per HTML:
  // a drawn pill is itself a link that takeSlots takes, and React still holds it.
  useLayoutEffect(() => {
    if (!root.current) return
    const taken = takeSlots(root.current, { chat: trust === 'chat', pictures })
    setSlots((last) => taken.length || last.length ? taken : last) // none, as before: not drawn again for it
  }, [html, trust, pictures])
  useLayoutEffect(() => { if (decorateEmoji && root.current) revealDrawnStills(root.current) }, [html, decorateEmoji])
  useLayoutEffect(() => {
    const painted = root.current
    if (!painted) return
    const copy = t('actions.copy')
    for (const button of painted.querySelectorAll('[data-gg-copy]')) { button.setAttribute('aria-label', copy); button.setAttribute('title', copy) }
    // A link nobody claims is left to the browser (`linkClick`): it opens outside, never in this window.
    for (const link of painted.querySelectorAll<HTMLAnchorElement>('a[href]:not([href^="#"])')) { link.target = '_blank'; link.rel = 'noopener noreferrer' }
    // The transcript's own words for a diagram and a page: one figure, one name.
    return shown ? finish(painted, {
      diagram: translateSessionMessage('transcript.mermaidDiagram'),
      diagramFailed: translateSessionMessage('transcript.mermaidError'),
      viewDiagram: translateSessionMessage('transcript.viewMermaid'),
      viewSvg: translateSessionMessage('transcript.viewSvg'),
      page: translateSessionMessage('transcript.htmlRenderTitle'),
      expandPage: translateSessionMessage('transcript.htmlRenderExpand'),
      closePage: translateSessionMessage('transcript.htmlRenderClose'),
      svgFailed: (reason) => t(`messaging:message.svgFigure.${SVG_FAILURE[reason]}`),
    }, canReply ? {
      label: translateSessionMessage('transcript.htmlRenderReplyAs'), send: translateSessionMessage('transcript.htmlRenderReplySend'),
      cancel: translateSessionMessage('transcript.htmlRenderReplyCancel'),
      submit: (text) => {
        const { chat, message } = replyTo.current
        if (chat && message) sendPageReply(chat.store.get().sendMessageToChat, message, text)
      },
    } : undefined) : undefined
  // A source edit can retry a failed renderer even if the normalized markup is unchanged.
  }, [html, content, t, shown, canReply])

  /** A link's click: the message's chat, the host, the web-link policy, in that order; true when one of them took it. */
  const follow = (href: string, event: WebLinkClick): boolean => {
    const link = event.metaKey || event.ctrlKey ? besideLink(href) : href
    noteDeliveryOpened(message, href)
    return !!link && ((message ? followMessageLink(link, { message }) : followMessageLink(link)) || !!onOpenLink?.(href, event) || openWebLink(href, event))
  }
  const linkClick = (href: string) => (event: MouseEvent) => {
    // A link nobody claimed goes to the system browser only if it is a web, mail or phone link.
    if (follow(href, event) || !EXTERNAL_LINK.test(href)) event.preventDefault()
  }
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as Element
    // A slot's component and a figure answer their own clicks.
    if (target.closest('[data-gg-slot], [data-gg-figure]')) return
    // copyTextWithFeedback says a refusal itself (a notice), so the failure needs nothing more here.
    if (copyCodeOnClick(target, copyTextWithFeedback, () => undefined)) return
    const link = target.closest<HTMLAnchorElement>('a[href]')
    if (!link) return
    const href = link.getAttribute('href') ?? ''
    // Footnote references and heading anchors scroll inside this document; they never navigate the app.
    if (href.startsWith('#')) {
      event.preventDefault()
      revealMarkdownAnchor(event.currentTarget, href.slice(1))
    } else linkClick(href)(event)
  }

  const draw = ({ kind, href, text }: Slot): ReactNode => {
    if (kind === 'file-pill') return <MentionPill href={href} file={text} mention title={text} onClick={linkClick(href)}>{text}</MentionPill>
    // A group file's link written as its name reads as the file list reads it (摩擦单 F39).
    const plain = <a href={href} target="_blank" rel="noopener noreferrer" onClick={linkClick(href)}>{parseGroupFileLink(href) ? <GroupFileName name={text} /> : text}</a>
    if (kind === 'file-name') return plain
    if (kind === 'link-pill') {
      return <LinkPillGate href={href} onClick={linkClick(href)} plain={plain} messageChat={messageChat}>{text}</LinkPillGate>
    }
    if (renderImage) return renderImage({ src: href || undefined, alt: text })
    // While its code loads, the box the picture will have (pictureBox): the same answer, so nothing moves.
    const waiting = (key: string) => {
      const box = pictureBox(key)
      return <span className="gg-md-picture-slot"><span className={box ? 'gg-md-picture' : 'gg-md-picture gg-md-picture--waiting'} data-picture="waiting" style={box} /></span>
    }
    const groupFile = parseGroupFileLink(href)
    if (groupFile) return <Suspense fallback={waiting(filePictureKey(groupFile))}><FilePicture link={groupFile} alt={text} message={message} /></Suspense>
    return <Suspense fallback={waiting(webPictureKey(href))}><WebPicture url={href} alt={text} /></Suspense>
  }

  if (!content) return null
  return <>
    <div ref={root} className={['gg-md', `gg-md--${density}`, onAccent && 'gg-md--on-accent', className].filter(Boolean).join(' ')}
      onClick={onClick} onLoadCapture={decorateEmoji ? revealFluentStill : undefined} dangerouslySetInnerHTML={html} />
    {slots.map((slot, index) => createPortal(draw(slot), slot.host, String(index)))}
  </>
}, sameMarkdownProps)

// A new identity of onOpenLink / renderImage is no reason to render again: callers pass inline arrows (a message bubble
// does on every render), and they are only called on a click or when a picture is drawn. Whether one is given still counts.
function sameMarkdownProps(prev: MarkdownProps, next: MarkdownProps): boolean {
  for (const key of new Set([...Object.keys(prev), ...Object.keys(next)]) as Set<keyof MarkdownProps>) {
    if (key === 'onOpenLink' || key === 'renderImage' ? !prev[key] !== !next[key] : prev[key] !== next[key]) return false
  }
  return true
}
