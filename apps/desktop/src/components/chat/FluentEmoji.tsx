import { useState, type Ref } from 'react'
import { fluentEmojiAsset, type FluentEmojiAsset } from '@gugu/session-chat-ui/fluent-emoji-assets'
import { usePrefersReducedMotion } from '../../hooks/usePrefersReducedMotion'
import { useConversationVisibility } from './useConversationVisibility'
import { FLUENT_INLINE, splitFluentText } from './fluentEmojiText'
import './fluent-emoji.css'

/** Reactions omit preview entirely. The picker can pass hover/focus intent without remounting the still glyph. */
export function FluentEmoji({ unicode, preview }: { unicode: string; preview?: boolean }) {
  const asset = fluentEmojiAsset(unicode)
  if (!asset) return <span>{unicode}</span>
  return <EmojiGlyph key={unicode} unicode={unicode} asset={asset} preview={preview ? asset.animated : undefined} />
}

export function StandaloneFluentEmoji({ unicode, asset }: { unicode: string; asset: FluentEmojiAsset }) {
  return asset.animated
    ? <VisibleEmoji key={unicode} unicode={unicode} asset={asset} animation={asset.animated} />
    : <EmojiGlyph key={unicode} unicode={unicode} asset={asset} large />
}

/** A plain-text message fragment uses the same glyphs and grapheme rules as the rich message surface. */
export function InlineFluentText({ text }: { text: string }) {
  const runs = splitFluentText(text)
  return runs ? runs.map((run, index) => run.asset
    ? <EmojiGlyph key={index} unicode={run.text} asset={run.asset} inline /> : run.text) : text
}

function VisibleEmoji({ unicode, asset, animation }: { unicode: string; asset: FluentEmojiAsset; animation: string }) {
  const reduced = usePrefersReducedMotion()
  const { ref, shown } = useConversationVisibility<HTMLSpanElement>(!reduced)
  return <EmojiGlyph unicode={unicode} asset={asset} large play={shown ? animation : undefined} viewportRef={ref} />
}

function EmojiGlyph({ unicode, asset, large = false, play, preview, inline = false, viewportRef }: {
  unicode: string
  asset: FluentEmojiAsset
  large?: boolean
  play?: string
  preview?: string
  inline?: boolean
  viewportRef?: Ref<HTMLSpanElement>
}) {
  const [stillReady, setStillReady] = useState(false)
  return (
    <span ref={viewportRef} className={inline ? FLUENT_INLINE : 'gg-fluent-emoji'} data-fluent-size={large ? 'large' : undefined}>
      {play ? <AnimatedGlyph url={play} /> : preview ? <PreviewGlyph url={preview} /> : null}
      <img className="gg-fluent-emoji-image" data-fluent-still data-ready={stillReady || undefined}
        src={asset.still} loading={inline ? 'lazy' : undefined} decoding={inline ? 'async' : undefined} alt="" aria-hidden="true" draggable={false} onLoad={() => setStillReady(true)} />
      {/* Unicode stays in the selectable, accessible text tree. The images are decoration only. */}
      <span data-fluent-unicode>{unicode}</span>
    </span>
  )
}

// Idle picker cells neither subscribe to system settings nor assign an animated source.
function PreviewGlyph({ url }: { url: string }) {
  return usePrefersReducedMotion() ? null : <AnimatedGlyph url={url} />
}

// An animation that could not be fetched (offline, not on the site) leaves the still in place and is not asked for again
// until the app restarts: a glyph mounts this image every time it scrolls into view.
const unavailable = new Set<string>()

function AnimatedGlyph({ url }: { url: string }) {
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(() => unavailable.has(url))
  return failed ? null : <img className="gg-fluent-emoji-image" data-fluent-playing data-ready={ready || undefined}
    src={url} alt="" aria-hidden="true" draggable={false} onLoad={() => setReady(true)}
    onError={() => { unavailable.add(url); setFailed(true) }} />
}
