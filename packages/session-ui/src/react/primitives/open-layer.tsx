import { useCallback, useContext } from 'react';
import { SurfaceShownContext } from '../lib/surface-shown';
import { holdOpenLayer, type LayerReach } from '@gugu/session-shared/open-layer';

/**
 * Drawn inside a floating layer's portal, which Base UI mounts only while the layer is up: the window does not drag
 * beneath it meanwhile (@@@open-layer). The element says which window's document the layer is in.
 */
export function OpenLayer({ reach = 'window' }: { reach?: LayerReach }) {
  const shown = useContext(SurfaceShownContext);
  const hold = useCallback((node: HTMLElement | null) => (node ? holdOpenLayer(node.ownerDocument, reach) : undefined), [reach]);
  return shown ? <span hidden ref={hold} /> : null;
}
