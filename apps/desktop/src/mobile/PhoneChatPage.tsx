import { Capacitor } from '@capacitor/core'
import { useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives'
import { RETAINED_SURFACE_HIDDEN_STYLE, SurfaceShown } from '../lib/retainedSurface'
import { installPhoneChatMotion } from './phoneChatMotion'
import { PhoneBackLayerContext, type PhoneBackLayer } from './phoneBackLayer'
import './phone-chat-page.css'

/** Takes no room and makes no stacking context: its fixed children are placed and stacked as if portaled to the app. */
const PAGE_LAYERS_STYLE = { position: 'absolute', top: 0, left: 0, width: 0, height: 0 } as const

export type PhoneChatPageHandle = { back(): boolean }

/** One retained chat page, over the pager's real origin page on phones and beside its list on desktop. */
export function PhoneChatPage({ mobile, shown, covered = false, enabled, desktopShown, place, onBack, children, ref }: {
  mobile: boolean; shown: boolean; covered?: boolean; enabled: boolean; desktopShown: boolean; place: string | null
  onBack: () => void; children: ReactNode; ref: Ref<PhoneChatPageHandle>
}) {
  const page = useRef<HTMLDivElement>(null), dim = useRef<HTMLDivElement>(null)
  const visible = mobile ? shown : desktopShown
  const over = useRef<PhoneBackLayer>(null)
  const state = useRef({ shown: visible, covered, enabled, place, onBack })
  state.current = { shown: visible, covered, enabled, place, onBack }
  const motion = useRef<ReturnType<typeof installPhoneChatMotion> | null>(null)
  const wasShown = useRef(shown)
  const [layers, setLayers] = useState<HTMLDivElement | null>(null)
  useImperativeHandle(ref, () => ({ back: () => motion.current?.back() ?? false }), [])
  useLayoutEffect(() => {
    const element = page.current, shade = dim.current
    const root = element?.parentElement
    if (!mobile || !element || !shade || !root?.querySelector('[data-mobile-tab-pager]')) return
    // The list layer under the page: the pager and its tab bar (mounted while the page is shown; the bar is inert under it).
    const underlay = () => [...root.querySelectorAll<HTMLElement>(':scope > [data-mobile-tab-pager], :scope > [data-phone-tabbar]')]
    const controller = installPhoneChatMotion(element, underlay, shade, () => ({ ...state.current, over: over.current }), Capacitor.getPlatform() === 'ios')
    motion.current = controller
    return () => { controller.destroy(); motion.current = null }
  }, [mobile])
  useLayoutEffect(() => {
    if (shown && !wasShown.current) motion.current?.open()
    else motion.current?.placed()
    wasShown.current = shown
  }, [shown, enabled, place])
  return <>
    <div ref={dim} className="gg-phone-chat-dim" aria-hidden="true" />
    <div ref={page} data-shell-chat-detail="" className="gg-phone-chat-page" data-mobile={mobile || undefined}
      inert={!visible || (mobile && covered)}
      style={visible ? undefined : RETAINED_SURFACE_HIDDEN_STYLE}>
      <SurfaceShown shown={visible && !(mobile && covered)}>
        {mobile ? <PhoneBackLayerContext value={over}><UiPortalContainerProvider value={layers}>{children}</UiPortalContainerProvider></PhoneBackLayerContext> : children}
      </SurfaceShown>
    </div>
    {/* @@@page-layers - On a phone the page is retained when left, not unmounted: what it opens (cards, menus, sheets) is
        drawn in this layer, hidden and shown with the page instead of staying over the list. It sits beside the page, not in
        it: the page is its own stacking context, which would lift the persistent notice deck over the page's sheets. */}
    {mobile && <div ref={setLayers} data-phone-chat-layers="" style={visible ? PAGE_LAYERS_STYLE : RETAINED_SURFACE_HIDDEN_STYLE} />}
  </>
}
