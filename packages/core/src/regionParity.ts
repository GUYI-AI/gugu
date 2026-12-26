// Both regions export the same names with the same types. Only the default one is what `@gugu/core/region` types as,
// so without this a name added there and forgotten in China would show up only in a China build.
import type * as china from './region-cn';
import type * as overseas from './region-global';

type Assignable<_From extends To, To> = true;

export type RegionParity = [
  Assignable<typeof china, typeof overseas>,
  Assignable<typeof overseas, typeof china>,
];
