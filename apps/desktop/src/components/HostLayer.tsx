import { useLayoutEffect, useState } from 'react'
import { HOST_LAYER_SHOW, hostLayerWindowName } from '@/session/shared/aux-window'
import { mirrorDocument } from '@/session/renderer/lib/aux-document'
import { desktopIpc } from '@/platform/desktopIpc'

type Layer = { win: Window; root: HTMLElement }
let layer: Layer | null = null

/**
 * The window's one layer document (electron/host-layer.ts), opened as the window's UI starts and kept for the life of
 * this document. ❌ Open it when the first menu needs it: that moment can fall while a native dialog of this window (a
 * file chooser) is up, and then every window.open of this window returns null (Linux, dev 8384cf82).
 */
function openHostLayer(): Layer {
  const win = window.open('about:blank', hostLayerWindowName())
  if (!win) throw new Error('The host layer could not be opened')
  const doc = win.document
  mirrorDocument(document, doc)
  doc.documentElement.style.background = 'transparent'
  doc.body.style.cssText = 'margin:0;background:transparent;overflow:hidden'
  const root = doc.createElement('div')
  doc.body.append(root)
  return { win, root }
}

/**
 * @@@host-layer — the single way for something drawn by this window to float above a native web page view without the
 * page stepping aside (contract: electron/host-layer.ts). While `active`, the layer covers the window and takes the
 * keyboard, and this returns the element to portal into (pass it to UiPortalContainerProvider); otherwise it is hidden.
 * `null` until the layer is ready. Without Electron there are no native views: `undefined`, and the caller draws in place.
 */
export function useHostLayer(active: boolean): HTMLElement | null | undefined {
  const native = desktopIpc() !== null
  const [root, setRoot] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (native) layer ??= openHostLayer()
  }, [native])
  useLayoutEffect(() => {
    const ipc = active ? desktopIpc() : null
    if (!ipc || !layer) return
    setRoot(layer.root)
    void ipc.invoke(HOST_LAYER_SHOW, true)
    return () => {
      void ipc.invoke(HOST_LAYER_SHOW, false)
      setRoot(null)
    }
  }, [active])
  return native ? root : undefined
}
