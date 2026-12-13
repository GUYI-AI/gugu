import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { FileTextContent } from '@/components/preview/FileTextContent'
import { KeyboardDispatcher } from '@renderer/lib/commands/keyboard-dispatcher'
import { commandRegistry } from '@renderer/lib/commands/registry'
import { bridgeHotkeys } from '@renderer/lib/aux-document'
import { setAuxLayer } from '@renderer/app/aux-layers'
import { takeWindow } from '@renderer/app/aux-window-pool'
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@renderer/lib/stores/app-state'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'
vi.mock('@renderer/features/settings/use-app-settings-key', async () => {
  const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble')
  return { useAppSettingsKey: () => fakeAppSettings({}) }
})
it.each(['main','frame','popup'])('selection navigation in %s', async mode => {
  await page.viewport(1100,760)
  const host = document.body.appendChild(document.createElement('div'))
  host.className='gugu-skin'
  const root = createRoot(host)
  const frame=mode==='frame'?document.body.appendChild(document.createElement('iframe')):undefined
  if (frame) frame.style.cssText='width:1000px;height:620px'
  const aux=mode==='popup'?takeWindow(undefined,undefined):null
  const doc=mode==='popup'?aux!.win.document:frame?.contentDocument??document
  const surface=aux?.root??doc.body.appendChild(doc.createElement('div'))
  const layer=aux?.layer??doc.body.appendChild(doc.createElement('div'))
  const stopLayer=frame?setAuxLayer(doc,layer,surface):undefined
  const stopKeys=frame?bridgeHotkeys(doc):undefined
  const mark=()=>doc.activeElement?.getAttribute('data-file-selection-action')??doc.activeElement?.tagName
  const command=vi.fn()
  const release=commandRegistry.register({scopeId:'app',surface:'shell',getCommands:()=>[{id:'app.navigateBack',execute:command}]})
  try {
    const file={name:'note.md',target:'gugu-file://'+crypto.randomUUID()}
    const conversation={kind:'chat',chatId:crypto.randomUUID()} as const
    await act(async()=>root.render(<>
      <KeyboardDispatcher />
      {createPortal(<UiPortalContainerProvider value={layer}><FileTextContent kind="markdown" content="Choose this paragraph."
        selectable={{conversation,file,sends:true,cite:vi.fn()}} /></UiPortalContainerProvider>,surface)}
    </>))
    const p=surface.querySelector('[data-file-cite] p')!
    const range=doc.createRange()
    range.selectNodeContents(p)
    await act(async()=>{
      doc.getSelection()!.removeAllRanges()
      doc.getSelection()!.addRange(range)
      doc.dispatchEvent(new Event('selectionchange'))
    })
    await until('Copy visible',()=>!!layer.querySelector('.gugu-selection-menu:not([hidden]) [data-file-selection-action="copy"]'))
    const copy=layer.querySelector<HTMLButtonElement>('[data-file-selection-action="copy"]')!
    const press=async(key:string,altKey=false)=>{
      const e=new KeyboardEvent('keydown',{key,altKey,bubbles:true,cancelable:true,view:doc.defaultView})
      await act(async()=>{doc.activeElement!.dispatchEvent(e)})
      return {focus:mark(),prevented:e.defaultPrevented}
    }
    const enter=await press('F10',true)
    copy.focus()
    expect(doc.activeElement).toBe(copy)
    const right=await press('ArrowRight')
    const end=await press('End')
    const home=await press('Home')
    await press('ArrowLeft',true)
    expect(enter.focus).toBe('copy')
    expect(right.focus).toBe('cite')
    expect(end.focus).toBe('send')
    expect(home.focus).toBe('copy')
  } finally {
    release()
    await act(async()=>root.unmount())
    stopKeys?.()
    stopLayer?.()
    aux?.dispose()
    if(aux && !aux.win.closed) aux.win.close()
    if(!aux){surface.remove();layer.remove()}
    frame?.remove()
    host.remove()
  }
})
