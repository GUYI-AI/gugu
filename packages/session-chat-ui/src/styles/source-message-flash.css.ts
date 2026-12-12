import { globalStyle, keyframes } from '@vanilla-extract/css';
import { vars } from './theme.css';

// Match the chat host's source-message treatment, including standalone session pages. The fill is --muted (light #f5f5f5,
// dark #282828): --accent-tint-row is barely above the dark row background, so the row a jump lands on did not show.
const flash = keyframes({
  '0%, 18%': {
    background: `var(--muted, ${vars.bgSelected})`,
    boxShadow: `0 0 0 2px var(--accent-glow-soft, color-mix(in oklab, ${vars.fg} 12%, transparent))`,
    // The desktop chat's search words fade with the row (tokens.css ::highlight(gugu-search-hit)); this rule may win there.
    vars: { '--msg-src-flash-words': 'var(--text-selection, transparent)' },
  },
  '100%': { background: 'transparent', boxShadow: '0 0 0 2px transparent', vars: { '--msg-src-flash-words': 'transparent' } },
});

globalStyle('.msg-src-flash', {
  borderRadius: `var(--radius-control, ${vars.radiusMd})`,
  animation: `${flash} 1.4s ease-out`,
});
