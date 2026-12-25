import { motion, AnimatePresence } from 'framer-motion'
import type { ReactionGroup } from '@gugu/core/shared/types/chat'
import { reactionLabel } from '@gugu/core/shared/ui/reactionCatalog'
import { i18n } from '../../i18n/runtime'
import { COLOR_MUTED } from './chatPresentation'
import { FluentEmoji } from './FluentEmoji'

export function ReactionBar({ reactions, isMine, onToggle }: {
  reactions: ReactionGroup[]
  isMine: boolean
  onToggle: (emoji: string) => void
}) {
  return (
    <div data-message-reactions="true" style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginBlock: '4px', justifyContent: isMine ? 'flex-end' : 'flex-start' }}>
      <AnimatePresence>
        {reactions.map((r) => (
          <motion.button
            key={r.emoji} className="gg-reaction-chip" title={reactionLabel(r.emoji, i18n.language) ?? undefined}
            aria-pressed={r.my_reaction}
            onClick={() => onToggle(r.emoji)}
            whileTap={{ scale: 0.9 }}
            animate={r.my_reaction ? { scale: [1, 1.2, 1] } : { scale: 1 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            style={{
              background: r.my_reaction ? 'var(--live-soft)' : 'color-mix(in oklab, var(--fg) 6%, transparent)', // @@@live-accent (Refs #6105) 「我点过」是 selected 态
              border: r.my_reaction ? '1px solid var(--live)' : '1px solid transparent',
              borderRadius: 'var(--radius-surface)',
              minHeight: 24,
              padding: '0 8px',
              fontSize: 'var(--font-caption)',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
            }}
          >
            <FluentEmoji unicode={r.emoji} />
            <span style={{ fontSize: 'var(--font-caption)', color: COLOR_MUTED }}>{r.count}</span>
          </motion.button>
        ))}
      </AnimatePresence>
    </div>
  )
}
