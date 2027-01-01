import { style } from '@vanilla-extract/css'

// The exposed composer column contains both portals. Its top is also the top of
// the first content band, regardless of which portal appended that band.
// The phone capsule intercepts presses on the lower half of an overlapping button,
// even when its separate control row is absent.
export const composerBandClearance = style({
  selectors: {
    ':has([data-composer-top-band]:not(:empty), [data-phone-capsule], [data-phone-composer-controls]:not([hidden])) > &': { marginBottom: 8 },
  },
})
