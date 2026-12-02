import {
  createContext,
  lazy,
  Suspense,
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ComponentProps,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import { CodeBlock, defaultComponents, defaultRemarkPlugins, Streamdown, type CustomRendererProps, type PluginConfig } from 'streamdown'
import 'katex/dist/katex.min.css'
import '@gugu/session-shared/markdown.css'
import './markdownPicture.css'
import {
  markdownRehypePlugins,
  markdownRemarkPlugins,
  normalizeMarkdownSource,
  normalizeMarkdownSourceWithLines,
  type MarkdownDialectOptions,
  type MarkdownTrust,
  hookLinkIconFallback,
  rehypeLinkIcons,
} from '@gugu/session-shared/markdown/dialect'
import { readEffectiveHostTheme, subscribeToHostTheme } from '@renderer/lib/theme/host-theme'
import { MermaidDiagram } from '@renderer/lib/ui/mermaid-diagram'
import { svgFigure, svgPalette } from '@gugu/session-chat-ui/svg'
import { parseGroupFileLink } from '@gugu/core/shared/ui/guguLink'
import { publicWebUrl } from '@gugu/core/shared/publicWebHost'
import { filePictureKey, pictureBox, webPictureKey } from './pictureBox'
import { displayAgentReferences, isMentionMarkerUrl } from '../../lib/mentionMdast'
import { markdownCodeHighlighter } from './codeHighlight'
import { PlatformCodeBlock } from './PlatformCodeBlock'
import { PlatformCopyButton } from './PlatformCopyButton'
import { PlatformTable } from './PlatformTable'
import { HtmlRenderFrame } from './HtmlRenderFrame'
import { HTML_RENDER_LANGUAGE, HTML_RENDER_MAX_BYTES, readHtmlRenderDeclaredHeight } from '@gugu/session-chat-ui/html-render'
import { MarkdownStreamingContext } from './markdownStreaming'
import { useMobileShell } from '@/hooks/useMobileShell'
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
import { rehypeSourceLines } from './sourceLines'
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
const DefaultImage = defaultComponents.img
const EXTERNAL_LINK = /^(https?:|mailto:|tel:)/i

/** A link's words when they are plain text (no emphasis, code or image inside); null otherwise. */
function onlyText(children: ReactNode): string | null {
  if (typeof children === 'string') return children
  return Array.isArray(children) && children.length === 1 && typeof children[0] === 'string' ? children[0] : null
}

function MermaidRenderer({ code, isIncomplete }: CustomRendererProps) {
  const density = useContext(DensityContext)
  if (isIncomplete) {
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
function SvgRenderer({ code, isIncomplete }: CustomRendererProps) {
  const { t } = useTranslation('messaging')
  // Subscribed so a light/dark flip re-renders: the palette is read from the page as the theme is now.
  useSyncExternalStore(subscribeToHostTheme, readEffectiveHostTheme, () => 'light' as const)
  const figure = isIncomplete ? null : svgFigure(code, svgPalette(document.documentElement))
  if (figure?.ok) {
    return <img className="gg-md-svg" src={figure.src} width={figure.width} height={figure.height} alt="" draggable={false} />
  }
  return (
    <div>
      {figure && <div className="gg-md-svg-failed" role="alert">{t(`message.svgFigure.${SVG_FAILURE[figure.reason]}`)}</div>}
      <CodeBlock code={code} language="svg" isIncomplete={isIncomplete} lineNumbers={false}>
        <PlatformCopyButton key={code} text={code} kind="code" />
      </CodeBlock>
    </div>
  )
}

/** A ```html-render fence: the agent's page in a sandboxed frame (HtmlRenderFrame); while it streams, its source. */
function HtmlRenderRenderer({ code, isIncomplete, meta }: CustomRendererProps) {
  if (!isIncomplete && new Blob([code]).size <= HTML_RENDER_MAX_BYTES) return <HtmlRenderFrame code={code} declaredHeight={readHtmlRenderDeclaredHeight(meta)} />
  return (
    <CodeBlock code={code} language="html" isIncomplete={isIncomplete} lineNumbers={false}>
      <PlatformCopyButton key={code} text={code} kind="code" />
    </CodeBlock>
  )
}

const PLUGINS: PluginConfig = {
  code: markdownCodeHighlighter,
  renderers: [
    { language: 'mermaid', component: MermaidRenderer },
    { language: 'svg', component: SvgRenderer },
    { language: HTML_RENDER_LANGUAGE, component: HtmlRenderRenderer },
  ],
}

/**
 * The stream animation (markdownStreaming.ts): ArcMD's 180 ms opacity on cubic-bezier(0.33, 0, 0.67, 1), staggered a
 * word at a time like the transcript's (a span per letter breaks kerning); markdown.css stills it under reduced motion.
 */
const STREAM_ANIMATION = { animation: 'fadeIn', duration: 180, easing: 'cubic-bezier(0.33, 0, 0.67, 1)', sep: 'word', stagger: 18 } as const

// Plugin arrays keep their identity per dialect option set, so a re-render never re-creates the processor.
const pluginCache = new Map<string, { remark: ReturnType<typeof markdownRemarkPlugins>; rehype: ReturnType<typeof markdownRehypePlugins> }>()
function pluginsFor(options: MarkdownDialectOptions) {
  const key = `${options.trust}|${options.hardBreaks ? 1 : 0}|${options.frontmatter ? 1 : 0}|${options.messageChat ?? ''}`
  let entry = pluginCache.get(key)
  if (!entry) {
    // Link pills are a chat bubble's: documents and previews keep their links as written.
    // codeMeta hands a fence's header to its renderer (`meta`): ```html-render height=320.
    entry = { remark: [...markdownRemarkPlugins(options), defaultRemarkPlugins.codeMeta!], rehype: markdownRehypePlugins(options, options.trust === 'chat' ? [rehypeGroupFilePills, rehypeLinkPills, rehypeLinkIcons] : [rehypeGroupFilePills]) }
    pluginCache.set(key, entry)
  }
  return entry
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
  // Streamdown's memo ignores `components` and plugin arrays: callbacks are read through refs, and anything
  // that changes the element mapping is part of the key below.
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
  // A pill's hover says which version it was picked on, in the person's language (read through a ref, as the callbacks are).
  const { t } = useTranslation('messaging')
  const tRef = useRef(t)
  tRef.current = t
  useEffect(() => hookFilePillCopy(), [])
  useEffect(() => hookLinkIconFallback(), [])

  const streaming = useContext(MarkdownStreamingContext)
  const plugins = pluginsFor({ trust, hardBreaks, frontmatter, messageChat })
  const source = useMemo(() => normalizeMarkdownSource(displayAgentReferences(content)), [content])
  const sourcePlugins = useMemo<PluggableList>(() => sourceLines ? [...plugins.rehype, [rehypeSourceLines, { source, lineOf: normalizeMarkdownSourceWithLines(displayAgentReferences(content)).lineOf }]] : plugins.rehype, [content, plugins, source, sourceLines])
  const mobile = useMobileShell()
  const phoneTable = mobile && trust === 'document'
  const components = useMemo(
    () => ({
      // Every code block carries its copy button, whoever wrote it: copying is the reader's, the text its own.
      code: PlatformCodeBlock,
      ...(phoneTable ? { table: PlatformTable } : {}),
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
          const picked = groupFile.version === undefined ? null : tRef.current('filePill.picked', { version: groupFile.version })
          return <MentionPill href={href} file={label} mention title={picked ? `${label} (${picked})` : label} onClick={onClick} rest={attributes}>{label || children}</MentionPill>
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
        return <DefaultImage {...rest} node={node as never} src={src} alt={alt} />
      },
    }),
    [mentionMarker, hasImageRenderer, phoneTable, messageChat, trust]
  )

  if (!content) return null
  return (
    <DensityContext.Provider value={density}>
      <Streamdown
        key={`${trust}|${hardBreaks}|${frontmatter}|${mentionMarker ?? ''}|${hasImageRenderer}|${phoneTable}|${sourceLines}|${messageChat ?? ''}`}
        mode={streaming ? 'streaming' : 'static'}
        parseIncompleteMarkdown={streaming}
        isAnimating={streaming}
        animated={streaming ? STREAM_ANIMATION : false}
        lineNumbers={false}
        controls={trust === 'document' ? { code: { copy: false, download: false } } : false}
        linkSafety={{ enabled: false }}
        remarkPlugins={plugins.remark}
        rehypePlugins={sourcePlugins}
        plugins={PLUGINS}
        components={components}
        className={['gg-md', `gg-md--${density}`, onAccent && 'gg-md--on-accent', className].filter(Boolean).join(' ')}
      >
        {source}
      </Streamdown>
    </DensityContext.Provider>
  )
}, sameMarkdownProps)

// onOpenLink / renderImage are read through refs above, so a new identity is no reason to render and parse again:
// callers pass inline arrows (a message bubble does on every render). Whether one is given still counts, since that
// changes the element mapping.
function sameMarkdownProps(prev: MarkdownProps, next: MarkdownProps): boolean {
  for (const key of new Set([...Object.keys(prev), ...Object.keys(next)]) as Set<keyof MarkdownProps>) {
    if (key === 'onOpenLink' || key === 'renderImage' ? !prev[key] !== !next[key] : prev[key] !== next[key]) return false
  }
  return true
}
