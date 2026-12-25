import { useContext, useEffect, useRef } from 'react'
import { PhoneViewportContext } from '../../mobile/usePhoneViewport'

/**
 * The keyboard shortens the phone's page without scrolling it (@@@phone-keyboard-inset): a field low on a page would be
 * left behind it, with what is being typed. For the box that holds the pages: whenever the page's height changes, the
 * field being typed in is scrolled into what is left of it.
 */
export function useFocusedFieldAboveKeyboard<T extends HTMLElement>() {
  const pageHeight = useContext(PhoneViewportContext)?.viewportHeight
  const box = useRef<T>(null)
  useEffect(() => {
    const field = document.activeElement
    if (field?.matches('input, textarea') && box.current?.contains(field)) field.scrollIntoView({ block: 'nearest' })
  }, [pageHeight])
  return box
}
