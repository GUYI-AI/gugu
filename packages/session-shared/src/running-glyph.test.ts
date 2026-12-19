import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SHARED_BEAT_ANIMATIONS } from './running-glyph';

// The shared beat is joined by name (animation-visibility.ts); the loops' keyframes are in running-glyph.css. A stepped
// loop added or renamed there without its name here would run off the beat, adding its own frames.
describe('the shared beat names', () => {
  it('names every stepped loop of running-glyph.css', () => {
    const css = readFileSync(new URL('./running-glyph.css', import.meta.url), 'utf8');
    const stepped = [...css.matchAll(/animation:\s*([\w-]+)[^;]*steps\([^)]*\)[^;]*infinite/g)].map((match) => match[1]);
    expect(stepped.length).toBeGreaterThan(0);
    for (const name of stepped) expect(SHARED_BEAT_ANIMATIONS.has(name!), `${name} is not a shared-beat name`).toBe(true);
  });
});
