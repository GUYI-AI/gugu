import { createContext } from 'react';

/** A retained surface can stay mounted while its window is showing a different page. */
export const SurfaceShownContext = createContext(true);
