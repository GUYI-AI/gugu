import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const source = readFileSync(new URL('./native-chat-appearance.css.ts', import.meta.url), 'utf8');

it('backs the whole desktop dock without intercepting pointer events', () => {
  expect(source).toContain('const desktopDock = `:is(${bottomComposer}, ${desktopChatDock}):not([data-phone-shell] *)`');
  const fillRule = source.match(/globalStyle\(`\$\{desktopDock\}::after`, \{([\s\S]*?)\n\}\);/)?.[1];
  expect(fillRule).toBeDefined();
  expect(fillRule).toContain('...composerEdgeFade');
  expect(fillRule).toContain('top: `calc(anchor(${composerAnchor} top) - ${CHAT_COMPOSER_EDGE_FADE_PX}px)`');
  expect(fillRule).toContain('bottom: 0');
  expect(fillRule).toContain("linear-gradient(to bottom, transparent, var(--chat-bg) ${CHAT_COMPOSER_EDGE_FADE_PX}px)");
  expect(source).toMatch(/const composerEdgeFade = \{[^}]*pointerEvents: 'none'/);
});
