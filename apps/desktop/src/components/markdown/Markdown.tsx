import {
  createContext,
  lazy,
  Suspense,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ComponentProps,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import remend from 'remend'
import type { Element, ElementContent } from 'hast'
import 'katex/dist/katex.min.css'
import '@gugu/session-shared/markdown.css'
import './markdownPicture.css'
import {
  normalizeMarkdownSource,
  parseMarkdown,
  type MarkdownTrust,
  hookLinkIconFallback,
  rehypeLinkIcons,
} from '@gugu/session-shared/markdown/dialect'
import { rehypeFreshWords } from '@gugu/session-shared/markdown/fresh'
import { markdownToHast } from '@gugu/session-chat-ui/markdown-html'
import { readEffectiveHostTheme, subscribeToHostTheme } from '@renderer/lib/theme/host-theme'
import { MermaidDiagram } from '@renderer/lib/ui/mermaid-diagram'
import { svgFigure, svgPalette } from '@gugu/session-chat-ui/svg'
import { parseGroupFileLink } from '@gugu/core/shared/ui/guguLink'
import { publicWebUrl } from '@gugu/core/shared/publicWebHost'
import { filePictureKey, pictureBox, webPictureKey } from './pictureBox'
import { displayAgentReferences, isMentionMarkerUrl } from '../../lib/mentionMdast'
import { CodeBlock } from './CodeBlock'
import { MarkdownTable } from './MarkdownTable'
import { hastToReact, type HastComponents } from './hastToReact'
import { HtmlRenderFrame } from './HtmlRenderFrame'
import { fenceClosed, HTML_RENDER_LANGUAGE, HTML_RENDER_MAX_BYTES, readHtmlRenderDeclaredHeight } from '@gugu/session-chat-ui/html-render'
import { MarkdownStreamingContext } from './markdownStreaming'
import { FILE_PILL_CLASS, hookFilePillCopy, rehypeGroupFilePills } from './filePills'
import { LINK_PILL_CLASS, linkPillTarget, rehypeLinkPills } from './linkPills'
import { useAuth } from '../../store/auth'
import { useChatStore } from '../../store/chatContext'
import { MentionPill } from './MentionPill'
// Lazy: a link pill reads through the chat's readers (file metadata, messages, topics); Markdown itself stays free of them.
const LinkPill = lazy(() => import('./LinkPill').then(module => ({ default: module.LinkPill })))
import { GroupFileName } from './GroupFileName'
// Lazy for the same reason: a picture is drawn as the chat's attachments are, which render captions with Markdown.
const FilePicture = lazy(() => import('./MarkdownPicture').then(module => ({ default: module.FilePicture })))
const WebPicture = lazy(() => import('./MarkdownPicture').then(module => ({ default: module.WebPicture })))
import { revealMarkdownAnchor } from './revealAnchor'
import { besideLink, followLink } from '../../lib/guguLinks'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { PluggableList } from 'unified'
import { useOpenWebLink, type WebLinkClick } from '@/hooks/useOpenWebLink'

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
}

const DensityContext = createContext<MarkdownDensity>('compact')
/** The block being written ends in a code fence that has not closed yet: a diagram, figure or page waits, showing its source. */
const IncompleteContext = createContext(false)
const EXTERNAL_LINK = /^(https?:|mailto:|tel:)/i

/** A link's words when they are plain text (no emphasis, code or image inside); null otherwise. */
function onlyText(children: ReactNode): string | null {
  if (typeof children === 'string') return children
  return Array.isArray(children) && children.length === 1 && typeof children[0] === 'string' ? children[0] : null
}

type FenceProps = { code: string; incomplete: boolean; meta?: string }

function MermaidRenderer({ code, incomplete }: FenceProps) {
  const density = useContext(DensityContext)
  if (incomplete) {
    return (
      <pre>
        <code>{code}</code>
      </pre>
    )
  }
  return <MermaidDiagram chart={code} compact={density === 'compact'} />
}

const SVG_FAILURE = { 'too-large': 'tooLarge', invalid: 'invalid', 'no-viewbox': 'noViewbox' } as const

/** A ```svg fence: the agent's figure as an image (`svgFigure`); one that cannot be drawn stays code, saying why. */
function SvgRenderer({ code, incomplete }: FenceProps) {
  const { t } = useTranslation('messaging')
  // Subscribed so a light/dark flip re-renders: the palette is read from the page as the theme is now.
  useSyncExternalStore(subscribeToHostTheme, readEffectiveHostTheme, () => 'light' as const)
  const figure = incomplete ? null : svgFigure(code, svgPalette(document.documentElement))
  if (figure?.ok) {
    return <img className="gg-md-svg" src={figure.src} width={figure.width} height={figure.height} alt="" draggable={false} />
  }
  return (
    <div>
      {figure && <div className="gg-md-svg-failed" role="alert">{t(`message.svgFigure.${SVG_FAILURE[figure.reason]}`)}</div>}
      <CodeBlock code={code} language="svg" incomplete={incomplete} />
    </div>
  )
}

/** A ```html-render fence: the agent's page in a sandboxed frame (HtmlRenderFrame); while it streams, its source. */
function HtmlRenderRenderer({ code, incomplete, meta }: FenceProps) {
  if (!incomplete && new Blob([code]).size <= HTML_RENDER_MAX_BYTES) return <HtmlRenderFrame code={code} declaredHeight={readHtmlRenderDeclaredHeight(meta)} />
  return <CodeBlock code={code} language="html" incomplete={incomplete} />
}

const FENCES: Record<string, (props: FenceProps) => ReactNode> = { mermaid: MermaidRenderer, svg: SvgRenderer, [HTML_RENDER_LANGUAGE]: HtmlRenderRenderer }

const textOf = (node: ElementContent): string => node.type === 'text' ? node.value : node.type === 'element' ? node.children.map(textOf).join('') : ''

/** A fenced block (`pre > code`): its language's renderer, or the code block. Raw HTML's `pre` without code stays a `pre`. */
function Pre({ node, children, ...props }: { node: Element; children?: ReactNode }) {
  const incomplete = useContext(IncompleteContext)
  const code = node.children.find((child): child is Element => child.type === 'element' && child.tagName === 'code')
  if (!code) return <pre {...props}>{children}</pre>
  const classes = Array.isArray(code.properties.className) ? code.properties.className.map(String) : []
  const language = classes.find((name) => name.startsWith('language-'))?.slice('language-'.length) ?? ''
  const Fence = FENCES[language]
  const meta = typeof code.properties.metastring === 'string' ? code.properties.metastring : undefined
  if (Fence) return <Fence code={textOf(code)} incomplete={incomplete} meta={meta} />
  // A file preview's lines of the body: the code is drawn one element per line, which the selection reader counts.
  const { dataFileSourceStart, dataFileSourceEnd } = code.properties
  const sourceMarks = dataFileSourceStart === undefined ? undefined
    : { 'data-file-source-start': dataFileSourceStart, 'data-file-source-end': dataFileSourceEnd, 'data-file-source-code': '' }
  return <CodeBlock code={textOf(code)} language={language} incomplete={incomplete} sourceMarks={sourceMarks} />
}

const meaningful = (node: Element) => node.children.filter((child) => child.type !== 'text' || child.value.trim())
const only = (node: Element, tagName: string): boolean => {
  const children = meaningful(node)
  return children.length === 1 && children[0]!.type === 'element' && children[0]!.tagName === tagName
}

/** A paragraph that is only a picture is the picture: it keeps the block rhythm itself, not inside a `p`. */
function Paragraph({ node, children, ...props }: { node: Element; children?: ReactNode }) {
  return only(node, 'img') ? <>{children}</> : <p {...props}>{children}</p>
}

/** A list item whose one block is a paragraph holds the paragraph's words directly (a loose list's one-paragraph item). */
function ListItem({ node, children, ...props }: { node: Element; children?: ReactNode }) {
  if (!only(node, 'p')) return <li {...props}>{children}</li>
  const paragraph = (Array.isArray(children) ? children : [children]).find((child) => child !== null && typeof child === 'object') as { props: { children?: ReactNode } }
  return <li {...props}>{paragraph.props.children}</li>
}

// The surface's own rehype plugins, after the one sanitize pass. Link pills are a chat bubble's: documents and previews
// keep their links as written. One array per trust, so the shared pipeline keeps one processor for each.
const CHAT_PLUGINS: PluggableList = [rehypeGroupFilePills, rehypeLinkPills, rehypeLinkIcons]
const DOCUMENT_PLUGINS: PluggableList = [rehypeGroupFilePills]

/** Footnotes resolve across the whole text: a text that has any is never split into blocks. */
const FOOTNOTE = /\[\^[\w-]{1,200}\]/

/**
 * A reply being written, as blocks (its top-level nodes' source): each is parsed and drawn by itself, so a new word
 * redraws only the last block. Only while it streams; settled text is one document.
 */
function streamBlocks(source: string): string[] {
  if (FOOTNOTE.test(source)) return [source]
  const starts = parseMarkdown(source).children.map((node) => node.position?.start.offset).filter((at): at is number => at !== undefined)
  if (starts.length < 2) return [source]
  return starts.map((start, index) => source.slice(index === 0 ? 0 : start, starts[index + 1] ?? source.length))
}

type BlockOptions = { trust: MarkdownTrust; hardBreaks: boolean; frontmatter: boolean; messageChat?: string; sourceLines: boolean }

/**
 * One block of a body: the shared pipeline (dialect → sanitized hast, to-html's `markdownToHast`) drawn as React elements.
 * While it streams, words that arrived since its last paint fade in (`rehypeFreshWords`, the transcript's fade); its
 * first paint fades whole, as a block that appears mid-reply does.
 */
const MarkdownBlock = memo(function MarkdownBlock({ content, options, components, streaming, incomplete }: {
  content: string
  options: BlockOptions
  components: HastComponents
  streaming: boolean
  incomplete: boolean
}) {
  const shown = useRef({ count: 0, at: -Infinity })
  const painted = useRef(0)
  const tree = useMemo(() => {
    const hast = markdownToHast(content, options, options.trust === 'chat' ? CHAT_PLUGINS : DOCUMENT_PLUGINS)
    if (streaming) rehypeFreshWords({ from: shown.current.count, gapMs: performance.now() - shown.current.at, done: (count) => { painted.current = count } })(hast)
    return hast
  }, [content, options, streaming])
  useLayoutEffect(() => { shown.current = { count: painted.current, at: performance.now() } }, [tree])
  return <IncompleteContext.Provider value={incomplete}>{hastToReact(tree, components)}</IncompleteContext.Provider>
})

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

/** An `@` mention backed by the message's recipients stays the bold name it always was, an agent's the same as a person's (#68). */
function MemberMention({ children }: { children: ReactNode }) {
  return <span data-mention="true">{children}</span>
}

/**
 * The one markdown renderer of the React surfaces (chat, previews, documents, PR comments, extension notes).
 * Grammar, sanitizing and typography come from `@gugu/session-shared` — the transcript renders the same dialect.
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
}: MarkdownProps) {
  // Callbacks are read through refs, so a caller's new arrow never rebuilds the element mapping (sameMarkdownProps).
  const openLinkRef = useRef(onOpenLink)
  openLinkRef.current = onOpenLink
  const openWebLink = useOpenWebLink()
  const openWebLinkRef = useRef(openWebLink)
  openWebLinkRef.current = openWebLink
  const messageRef = useRef(message)
  messageRef.current = message
  const renderImageRef = useRef(renderImage)
  renderImageRef.current = renderImage
  const hasImageRenderer = !!renderImage
  useEffect(() => hookFilePillCopy(), [])
  useEffect(() => hookLinkIconFallback(), [])

  const streaming = useContext(MarkdownStreamingContext)
  const options = useMemo<BlockOptions>(() => ({ trust, hardBreaks, frontmatter, messageChat, sourceLines }), [trust, hardBreaks, frontmatter, messageChat, sourceLines])
  const text = useMemo(() => displayAgentReferences(content), [content])
  // While it streams: what is written so far with its open marks closed (remend), as blocks; settled: one document.
  const blocks = useMemo(() => streaming ? streamBlocks(remend(normalizeMarkdownSource(text))) : [text], [streaming, text])
  const components = useMemo<HastComponents>(
    () => ({
      // Every code block carries its copy button, whoever wrote it: copying is the reader's, the text its own.
      pre: Pre,
      p: Paragraph,
      li: ListItem,
      table: (props) => <MarkdownTable {...props} tools={trust === 'document'} />,
      a: ({ href, children, node: _node, ...rest }: ComponentPropsWithoutRef<'a'> & { node?: unknown }) => {
        // Only this render's nonce is a mention; any other `#ggm-*` (forged, stale) renders as plain text.
        if (mentionMarker && href === mentionMarker) return <MemberMention>{children}</MemberMention>
        if (isMentionMarkerUrl(href)) return <>{children}</>
        // Footnote references and heading anchors scroll inside this document; they never navigate the app.
        if (href?.startsWith('#')) {
          return (
            <a
              {...rest}
              href={href}
              onClick={(event) => {
                event.preventDefault()
                revealMarkdownAnchor(event.currentTarget.closest('.gg-md'), href.slice(1))
              }}
            >
              {children}
            </a>
          )
        }
        const onClick = (event: WebLinkClick & { preventDefault(): void }) => {
          // A link the host did not claim goes to the system browser only if it is a web, mail or phone link.
          const link = href && (event.metaKey || event.ctrlKey) ? besideLink(href) : href
          if ((href && link && ((messageRef.current ? followLink(link, { message: messageRef.current }) : followLink(link)) || openLinkRef.current?.(href, event) || openWebLinkRef.current(href, event))) || !EXTERNAL_LINK.test(href ?? '')) event.preventDefault()
        }
        const groupFile = href ? parseGroupFileLink(href) : null
        const classes = typeof rest.className === 'string' ? rest.className.split(/\s+/) : []
        const { className: _className, ...attributes } = rest
        // App 引用 pill: `@` + a group file's link (rehypeGroupFilePills) is the transcript's file pill; its click is the
        // link's, so it opens where that link opens — at the place it points at.
        if (href && groupFile && classes.includes(FILE_PILL_CLASS)) {
          const label = onlyText(children) ?? ''
          return <MentionPill href={href} file={label} mention title={label} onClick={onClick} rest={attributes}>{label || children}</MentionPill>
        }
        // A group file's link written as its name reads as the file list reads it (摩擦单 F39).
        const fileName = groupFile ? onlyText(children) : null
        const plain = (
          <a
            {...rest}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={onClick}
          >
            {fileName !== null ? <GroupFileName name={fileName} /> : children}
          </a>
        )
        // A chat link to a file, chat or message is drawn in place as the file pill, read as the person reading (linkPills.ts).
        if (href && classes.includes(LINK_PILL_CLASS)) {
          return <LinkPillGate href={href} onClick={onClick} plain={plain} rest={attributes} messageChat={messageChat}>{children}</LinkPillGate>
        }
        return plain
      },
      img: ({ src, alt, node, ...rest }: ComponentPropsWithoutRef<'img'> & { node?: { properties?: { dataLinkIcon?: unknown } } }) => {
        // A link's site icon (link-icons.ts) is a bare image in the link's words, never a picture with controls.
        if (node?.properties?.dataLinkIcon !== undefined) return <img {...rest} src={src} alt="" />
        if (hasImageRenderer) return renderImageRef.current?.({ src: typeof src === 'string' ? src : undefined, alt: alt ?? '' })
        // A picture in someone's words: a group's file or a web address (the dialect keeps only these images in `chat`).
        if (trust === 'chat' && typeof src === 'string') {
          const groupFile = parseGroupFileLink(src)
          // While its code loads, the box the picture will have (pictureBox): the same answer, so nothing moves.
          const waiting = (key: string) => {
            const box = pictureBox(key)
            return <span className="gg-md-picture-slot"><span className={box ? 'gg-md-picture' : 'gg-md-picture gg-md-picture--waiting'} data-picture="waiting" style={box} /></span>
          }
          if (groupFile) return <Suspense fallback={waiting(filePictureKey(groupFile))}><FilePicture link={groupFile} alt={alt ?? ''} message={messageRef.current} /></Suspense>
          if (publicWebUrl(src)) return <Suspense fallback={waiting(webPictureKey(src))}><WebPicture url={src} alt={alt ?? ''} /></Suspense>
        }
        // A remaining source (one being written, or a host's own scheme) is drawn as written; none, nothing.
        return src ? <img {...rest} src={src} alt={alt} /> : null
      },
    } as HastComponents),
    [mentionMarker, hasImageRenderer, messageChat, trust]
  )

  if (!content) return null
  return (
    <DensityContext.Provider value={density}>
      <div className={['gg-md', `gg-md--${density}`, onAccent && 'gg-md--on-accent', className].filter(Boolean).join(' ')}>
        {blocks.map((block, index) => (
          <MarkdownBlock key={index} content={block} options={options} components={components} streaming={streaming}
            incomplete={streaming && index === blocks.length - 1 && openFence(block)} />
        ))}
      </div>
    </DensityContext.Provider>
  )
}, sameMarkdownProps)

/** The block being written is a code fence whose closing line has not come yet (the transcript's `fenceClosed`). */
const openFence = (block: string) => /^[ \t]{0,3}(`{3,}|~{3,})/.test(block) && !fenceClosed(block)

// onOpenLink / renderImage are read through refs above, so a new identity is no reason to render and parse again:
// callers pass inline arrows (a message bubble does on every render). Whether one is given still counts, since that
// changes the element mapping.
function sameMarkdownProps(prev: MarkdownProps, next: MarkdownProps): boolean {
  for (const key of new Set([...Object.keys(prev), ...Object.keys(next)]) as Set<keyof MarkdownProps>) {
    if (key === 'onOpenLink' || key === 'renderImage' ? !prev[key] !== !next[key] : prev[key] !== next[key]) return false
  }
  return true
}
