import { globalStyle } from '@vanilla-extract/css';

// @@@tail-room — a block that keeps room at its end (`HtmlBlock.tailRoom`), the way a chat bubble keeps room for its time
// and reply mark (desktop `messageBubbleChrome.css` `.msg-time-room`): an invisible span of that width after the last
// line's words. It fits ⇒ the line keeps its place; it does not ⇒ it wraps to a line of its own. A block that ends in no
// text (a code block, a table) gets a line of that height instead. Measured offscreen under the same rules (layout.ts).
const room = 'var(--gg-md-tail-room, 0px)';
globalStyle([
  '.gg-md--tail-room > :is(p, h1, h2, h3, h4, h5, h6):last-child::after',
  '.gg-md--tail-room > :is(ul, ol):last-child > li:last-child:not(:has(> p:last-child))::after',
  '.gg-md--tail-room > :is(ul, ol):last-child > li:last-child > p:last-child::after',
  '.gg-md--tail-room > blockquote:last-child > p:last-child::after',
].join(', '), { content: '""', display: 'inline-block', width: room, height: '1px', verticalAlign: 'baseline' });
globalStyle('.gg-md--tail-room:has(> :last-child:not(p, h1, h2, h3, h4, h5, h6, ul, ol, blockquote))', { paddingBottom: 18 });
