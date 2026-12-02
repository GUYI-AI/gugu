import {
  setExtensionHostWindowChannel as bindExtensionHostWindowChannel,
  type ExtensionHostWindowChannel,
} from '@main/core/extensions/extension-bridge-relay'
import { pushAppStateToAllSurfaces, pushContextToAllSurfaces } from '@main/core/extensions/extension-bridge'
import { openLink } from '@main/core/extensions/gugu-links'
import type { LinkOpenOutcome } from '@shared/extensions/open-link'

export function setExtensionHostWindowChannel(channel: ExtensionHostWindowChannel | null): void {
  bindExtensionHostWindowChannel(channel, {
    pushAppState: pushAppStateToAllSurfaces,
    pushContext: pushContextToAllSurfaces,
  })
}

export async function openEmdashLink(url: string): Promise<LinkOpenOutcome> {
  return await openLink(url)
}
