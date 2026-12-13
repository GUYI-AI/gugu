import { useEffect } from 'react';
import { useUiPortalContainer } from '@gugu/session-ui/react/primitives';
import { auxLayerOf } from '@renderer/app/aux-layers';
import { commandRegistry } from './registry';
import type { CommandProvider } from './types';

export function useCommandDocument(): Document {
  const doc = useUiPortalContainer()?.ownerDocument;
  // Shell overlays can also use a separate document, inside the main window.
  return doc && auxLayerOf(doc) ? doc : globalThis.document;
}

/** Component-owned handlers live for exactly as long as their surface. */
export function useCommandProvider(provider: CommandProvider, scope: 'global' | 'window' = provider.scopeId === 'app' ? 'global' : 'window'): void {
  const doc = useCommandDocument();
  const owner = scope === 'global' ? null : doc;
  useEffect(() => commandRegistry.register(provider, owner), [provider, owner]);
}
