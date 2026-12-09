import { useState, type Ref } from 'react'
import { fluentEmojiAsset, type FluentEmojiAsset } from '@gugu/session-chat-ui/fluent-emoji-assets'
import { usePrefersReducedMotion } from '../../hooks/usePrefersReducedMotion'
import { useConversationVisibility } from './useConversationVisibility'
import './fluent-emoji.css'

/** Reactions omit preview entirely. The picker can pass hover/focus intent without remounting the still glyph. */
export function FluentEmoji({ unicode, preview }: { unicode: string; preview?: boolean }) {
  const asset = fluentEmojiAsset(unicode)
  if (!asset) return <span>{unicode}</span>
  return preview !== undefined
    ? <VisibleEmoji key={unicode} unicode={unicode} asset={asset} active={preview} />
    : <EmojiGlyph key={unicode} unicode={unicode} asset={asset} />
}

export function StandaloneFluentEmoji({ unicode, asset }: { unicode: string; asset: FluentEmojiAsset }) {
  return <VisibleEmoji key={unicode} unicode={unicode} asset={asset} active large />
}

function VisibleEmoji({ unicode, asset, active, large }: {
  unicode: string
  asset: FluentEmojiAsset
  active: boolean
  large?: boolean
}) {
  const reduced = usePrefersReducedMotion()
  const { ref, shown } = useConversationVisibility<HTMLSpanElement>(active && !reduced)
  return <EmojiGlyph unicode={unicode} asset={asset} large={large} play={shown} viewportRef={ref} />
}

function EmojiGlyph({ unicode, asset, large = false, play = false, viewportRef }: {
  unicode: string
  asset: FluentEmojiAsset
  large?: boolean
  play?: boolean
  viewportRef?: Ref<HTMLSpanElement>
}) {
  const [stillReady, setStillReady] = useState(false)
  return (
    <span ref={viewportRef} className="gg-fluent-emoji" data-fluent-size={large ? 'large' : undefined}>
      {play && <AnimatedGlyph url={asset.animated} />}
      <img className="gg-fluent-emoji-image" data-fluent-still data-ready={stillReady || undefined}
        src={asset.still} alt="" aria-hidden="true" draggable={false} onLoad={() => setStillReady(true)} />
      {/* Unicode stays in the selectable, accessible text tree. The images are decoration only. */}
      <span data-fluent-unicode>{unicode}</span>
    </span>
  )
}

function AnimatedGlyph({ url }: { url: string }) {
  const [ready, setReady] = useState(false)
  return <img className="gg-fluent-emoji-image" data-fluent-playing data-ready={ready || undefined}
    src={url} alt="" aria-hidden="true" draggable={false} onLoad={() => setReady(true)} />
}
