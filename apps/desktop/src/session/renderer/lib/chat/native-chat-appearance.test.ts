import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const source = readFileSync(new URL('./native-chat-appearance.css.ts', import.meta.url), 'utf8');

it('paints only the desktop bottom gap from the composer card to the slot edge', () => {
  expect(source).toContain('const desktopComposerColumn = `${bottomComposer} > :last-child:not([data-phone-shell] *)`');
  const fillRule = source.match(/globalStyle\(`\$\{desktopComposerColumn\}::after`, \{([\s\S]*?)\n\}\);/)?.[1];
  expect(fillRule).toBeDefined();
  expect(fillRule).toContain('...composerEdgeFade');
  expect(fillRule).toContain('top: `calc(anchor(${composerAnchor} bottom) - var(--radius-thread))`');
  expect(fillRule).toContain('bottom: 0');
  expect(fillRule).toContain("background: 'var(--chat-bg)'");
  expect(source).toMatch(/const composerEdgeFade = \{[^}]*pointerEvents: 'none'/);
});
