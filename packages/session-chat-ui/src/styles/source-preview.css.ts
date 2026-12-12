import { globalStyle, style } from '@vanilla-extract/css';

export const sourcePreviewBody = style({
  position: 'relative', display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 3,
  maxHeight: 54, overflow: 'hidden', fontSize: 12, lineHeight: '18px', textAlign: 'left',
  whiteSpace: 'normal', overflowWrap: 'anywhere', minWidth: 0,
  selectors: { '&[data-source-truncated]::after': {
    content: '"…"', position: 'absolute', right: 0, bottom: 0, paddingLeft: 4,
    background: 'var(--popover, var(--chat-bg-2))',
  } },
});
export const sourcePreviewTwoLines = style({ WebkitLineClamp: 2, maxHeight: 36 });
globalStyle(`${sourcePreviewBody} *`, { maxWidth: '100%', margin: 0, fontSize: 'inherit', lineHeight: 'inherit', pointerEvents: 'none' });
globalStyle(`${sourcePreviewBody} pre`, { whiteSpace: 'pre-wrap', overflow: 'hidden' });
globalStyle(`${sourcePreviewBody} table`, { tableLayout: 'fixed', borderCollapse: 'collapse', width: '100%' });
globalStyle(`${sourcePreviewBody} th, ${sourcePreviewBody} td`, { padding: '0 4px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });

/** The sent reply and annotation quote face, inside a bubble or its existing disclosure. */
export const citationFrame = style({
  display: 'block', minWidth: 0, maxWidth: '100%', overflow: 'hidden',
  borderLeft: '3px solid var(--bubble-quote-bar-other, currentColor)',
  paddingLeft: 7, boxSizing: 'border-box',
  selectors: {
    '&[data-mine="true"]': { borderLeftColor: 'var(--bubble-quote-bar-mine, currentColor)' },
    '&[role="button"]': { cursor: 'pointer' },
    '&:is(button)': { cursor: 'pointer', color: 'inherit', background: 'none', borderTop: 0, borderRight: 0, borderBottom: 0, paddingBlock: 0, paddingRight: 0, textAlign: 'left' },
    '&:focus-visible:not([data-pointer-focus])': { outline: '1px solid currentColor', outlineOffset: -1 },
  },
});
export const citationHeading = style({
  display: 'block', fontSize: 12, lineHeight: '18px',
  opacity: 0.65, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
});
export const CITATION_GROUP_GAP = 12;
export const citationAnnotations = style({
  display: 'grid', minWidth: 0, maxWidth: '100%', gap: CITATION_GROUP_GAP, alignSelf: 'stretch',
});
export const citationPair = style({ display: 'grid', minWidth: 0, gap: 4 });
export const citationComment = style({ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' });
export const citationExcerpt = style([sourcePreviewBody, sourcePreviewTwoLines, { opacity: 0.65, whiteSpace: 'pre-line' }]);
const bodyCitation = `${citationFrame}[data-citation-tier="body"]`;
globalStyle(`${bodyCitation} > ${citationHeading}, ${bodyCitation} > ${citationExcerpt}`, { fontSize: 'var(--font-body)', lineHeight: 'var(--lh-body)' });
globalStyle(`${bodyCitation} > ${citationExcerpt}`, { maxHeight: 'calc(2 * var(--lh-body))' });
