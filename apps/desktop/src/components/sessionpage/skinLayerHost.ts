import { createContext } from 'react'

/**
 * Where a surface takes the session skin's popup layer when its content is a query container. Engines before Chromium 129
 * (phone WebViews) make `container-type` the containing block of `position: fixed`, so a layer left in place drew
 * dialogs inside the scroll area, under the page header.
 */
export const SkinLayerHost = createContext<HTMLElement | null>(null)
