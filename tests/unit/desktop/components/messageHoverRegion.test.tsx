// @vitest-environment jsdom
import { act, createContext, useContext, type PointerEventHandler, type ReactNode, type Ref } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MessageHoverRegion, MessageHoverTrigger } from '@/components/chat/HoverActionBar'
import { readHoverOwner } from '@/components/chat/hover-owner'

type PreviewChange = (open: boolean, details: { reason: 'trigger-hover'; event: MouseEvent }) => void

vi.mock('@base-ui/react/preview-card', () => {
  const Request = createContext<PreviewChange | null>(null)
  return {
    PreviewCard: {
      Root: ({ open, onOpenChange, children }: { open: boolean; onOpenChange: PreviewChange; children: ReactNode }) =>
        <Request.Provider value={onOpenChange}><div data-open={open}>{children}</div></Request.Provider>,
      Trigger: ({ children, ref, onPointerMove }: { children: ReactNode; ref: Ref<HTMLDivElement>; onPointerMove: PointerEventHandler<HTMLDivElement> }) => {
        const request = useContext(Request)
        return <div ref={ref} data-trigger="" onPointerMove={onPointerMove}
          onClick={event => request?.(true, { reason: 'trigger-hover', event: event.nativeEvent })}
          onContextMenu={event => request?.(false, { reason: 'trigger-hover', event: event.nativeEvent })}>{children}</div>
      },
    },
  }
})

let root: Root | undefined
let container: HTMLDivElement | undefined

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  container?.remove()
  root = undefined
  container = undefined
  vi.unstubAllGlobals()
})

async function render({ lock = false, secondEnabled = true } = {}) {
  await act(async () => {
    root?.render(<>
      <MessageHoverRegion enabled forceOpen={lock} style={{}} actions={<span data-actions="first" />}>
        <MessageHoverTrigger>First</MessageHoverTrigger>
      </MessageHoverRegion>
      <MessageHoverRegion enabled={secondEnabled} forceOpen={false} style={{}} actions={<span data-actions="second" />}>
        <MessageHoverTrigger>Second</MessageHoverTrigger>
      </MessageHoverRegion>
    </>)
  })
}

function trigger(index: number) {
  const element = container?.querySelectorAll<HTMLElement>('[data-trigger]')[index]
  if (!element) throw new Error('missing hover trigger')
  return element
}

function visibleActions() {
  return Array.from(container?.querySelectorAll<HTMLElement>('[data-actions]') ?? [], item => item.dataset.actions)
}

async function pointer(target: EventTarget, type: string, clientX: number, buttons = 0) {
  await act(async () => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY: 10, buttons }))
  })
}

describe('message hover ownership', () => {
  it('waits for a still pointer to move on the row without a button held', async () => {
    await render()
    const second = trigger(1)
    await pointer(document, 'mousemove', 100)
    await pointer(second, 'click', 100)
    expect(visibleActions()).toEqual([])

    await pointer(second, 'pointermove', 110, 1)
    expect(visibleActions()).toEqual([])
    await pointer(second, 'pointerup', 110)
    expect(visibleActions()).toEqual(['second'])

    await pointer(second, 'contextmenu', 110)
    expect(visibleActions()).toEqual([])
    expect(readHoverOwner()).toBeNull()
  })

  it('gives a waiting row ownership after the menu lock releases', async () => {
    await render({ lock: true })
    expect(visibleActions()).toEqual(['first'])
    expect(readHoverOwner()?.locked).toBe(true)

    await pointer(trigger(1), 'click', 210)
    expect(visibleActions()).toEqual(['first'])

    await render()
    expect(visibleActions()).toEqual(['second'])
    expect(readHoverOwner()?.locked).toBe(false)
  })

  it('cancels a waiting row on leave and ignores opening a disabled row', async () => {
    await render({ lock: true })
    const second = trigger(1)
    await pointer(second, 'click', 310)
    await pointer(second, 'pointerleave', 320)
    await render()
    expect(visibleActions()).toEqual([])
    expect(readHoverOwner()).toBeNull()

    await render({ secondEnabled: false })
    await pointer(second, 'click', 330)
    expect(visibleActions()).toEqual([])
    expect(readHoverOwner()).toBeNull()
  })
})
