import type { ReactNode } from 'react';

/** Two meanings of one key, both drawn so the change is a turn and fade of the signed pair rather than a cut. */
export function PhoneGlyphSwap({ swapped, main, alt }: { swapped: boolean; main: ReactNode; alt: ReactNode }) {
  return <span data-phone-glyphs={swapped ? 'alt' : 'main'} aria-hidden="true"><span>{main}</span><span>{alt}</span></span>;
}
