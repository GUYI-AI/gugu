import { useCallback, useContext } from 'react';
import { holdOpenLayer, type LayerReach } from '@gugu/session-shared/open-layer';
import { SurfaceShownContext } from '../lib/surface-shown';

/** The marker lives inside the portal so its ownerDocument always belongs to the window displaying the layer. */
export function OpenLayer({ reach = 'window' }: { reach?: LayerReach }) {
  const shown = useContext(SurfaceShownContext);
  const hold = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    if (reach === 'scrim') return holdOpenLayer(node.ownerDocument, reach);

    // Base UI can keep its positioner mounted between openings (Select does this after the first use).
    // Its own hidden attribute tracks the end of the exit transition, even when React keeps this child.
    const positioner = node.parentElement!;
    let release: (() => void) | undefined;
    const sync = () => {
      if (!positioner.hidden) release ??= holdOpenLayer(node.ownerDocument, reach);
      else { release?.(); release = undefined; }
    };
    const observer = new MutationObserver(sync);
    observer.observe(positioner, { attributeFilter: ['hidden'] });
    sync();
    return () => { observer.disconnect(); release?.(); };
  }, [reach]);
  return shown ? <span hidden ref={hold} /> : null;
}
