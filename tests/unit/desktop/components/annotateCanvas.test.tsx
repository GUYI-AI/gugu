// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../../support/testHarness'
import { boundsOf, editShape, newDocument } from '../../../../apps/desktop/src/components/imageAnnotate/annotateModel'
import { useAnnotateCanvas, type ViewerPicture } from '../../../../apps/desktop/src/components/imageAnnotate/useAnnotateCanvas'

let editor: ReturnType<typeof useAnnotateCanvas>
let harness: ReturnType<typeof createReactHarness>
function Probe({ viewerPicture, size = [800, 600] }: { viewerPicture?: () => ViewerPicture | undefined; size?: [number, number] }) {
  editor = useAnnotateCanvas(newDocument(...size), viewerPicture)
  const text = editor.doc.shapes.find(shape => shape.id === editor.editingText && shape.kind === 'text')
  return <div className="ia-editor" tabIndex={0}><div ref={editor.stage} onPointerDown={editor.onPointerDown} onPointerMove={editor.onPointerMove}
    onPointerUp={editor.onPointerUp} onPointerCancel={editor.onPointerCancel}><canvas ref={editor.vectors} /></div><input aria-label="Words" />
    {text?.kind === 'text' ? <div className="ia-text-editor"><textarea value={text.text} readOnly onBlur={editor.finishTextEdit} /></div> : null}</div>
}
beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { constructor(private notify: () => void) {} observe(element: HTMLElement) {
    Object.defineProperties(element, { clientWidth: { value: 432 }, clientHeight: { value: 332 } }); this.notify()
  } disconnect() {} })
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, editor.doc.crop.width * editor.scale, editor.doc.crop.height * editor.scale))
  harness = createReactHarness()
  await harness.render(createNode(Probe))
  Object.assign(editor.stage.current!, { setPointerCapture: vi.fn(), hasPointerCapture: () => false, releasePointerCapture: vi.fn() })
})
afterEach(() => { harness.cleanup(); vi.unstubAllGlobals() })
async function pointer(type: string, x: number, y: number, id = 1) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x * editor.scale, clientY: y * editor.scale })
  Object.defineProperty(event, 'pointerId', { value: id })
  await act(async () => editor.stage.current!.dispatchEvent(event))
}
describe('annotation canvas interaction', () => {
  it('starts from the viewed image rectangle and keeps subsequent gestures in its existing view state', async () => {
    // The person zoomed the viewer to twice its initial fit: the editor keeps that picture where the viewer drew it.
    const viewerPicture = vi.fn(() => ({ rect: new DOMRect(100, 80, 800, 600), zoom: 2 }))
    await harness.render(createNode(Probe, { key: 'from-viewer', viewerPicture }))
    expect(editor.scale).toBe(1)
    expect(editor.view).toEqual({ zoom: 2, x: 284, y: 214 })
    expect(viewerPicture).toHaveBeenCalledTimes(1)
    await act(async () => editor.chooseTool('marker'))
    expect(editor.scale).toBe(1)
    expect(editor.view).toEqual({ zoom: 2, x: 284, y: 214 })
    expect(viewerPicture).toHaveBeenCalledTimes(1)
  })
  it('fits an unzoomed viewer picture taller than the stage inside it (a phone editor has less height than its viewer)', async () => {
    const viewerPicture = () => ({ rect: new DOMRect(0, -100, 800, 600), zoom: 1 })
    await harness.render(createNode(Probe, { key: 'tall-viewer', viewerPicture }))
    // Stage 432×332: the 800×600 picture shrinks to 432×324, then moves only as far as it needs to sit inside the stage.
    expect(editor.scale * 800).toBeCloseTo(432, 5)
    expect(editor.scale * 600).toBeCloseTo(324, 5)
    expect(editor.view.x).toBeCloseTo(432 - 216 - 800 * editor.scale / 2, 5)
    expect(editor.view.y).toBeCloseTo(332 - 166 - 600 * editor.scale / 2, 5)
  })

  it('keeps an unzoomed picture whose height exactly fits inside the stage despite float rounding', async () => {
    // A 1170×3513 screenshot drawn 584 high from the top: 584 × (332 / 584) is a hair over 332, and the fit must still hold.
    const rect = new DOMRect(0, 0, 584 * 1170 / 3513, 584)
    await harness.render(createNode(Probe, { key: 'exact-height', size: [1170, 3513], viewerPicture: () => ({ rect, zoom: 1 }) }))
    const height = 3513 * editor.scale, top = 166 + editor.view.y - height / 2
    expect(height).toBeCloseTo(332, 5)
    expect(top).toBeGreaterThanOrEqual(-1e-6)
    expect(top + height).toBeLessThanOrEqual(332 + 1e-6)
  })
  it('keeps the zoom the person gave that picture in the viewer', async () => {
    const rect = new DOMRect(0, 0, 1168 * 1170 / 3513, 1168)
    await harness.render(createNode(Probe, { key: 'zoomed-tall', size: [1170, 3513], viewerPicture: () => ({ rect, zoom: 2 }) }))
    expect(3513 * editor.scale).toBeCloseTo(664, 5)
  })

  it('creates one editable rectangle per drag, moves it, recolors it, and undoes the changes', async () => {
    await pointer('pointerdown', 20, 20); await pointer('pointermove', 100, 80); await pointer('pointerup', 100, 80)
    expect(editor.history.past).toHaveLength(1)
    expect(boundsOf(editor.doc.shapes[0])).toEqual({ x: 20, y: 20, width: 80, height: 60 })
    await pointer('pointerdown', 60, 20); await pointer('pointermove', 80, 30); await pointer('pointerup', 80, 30)
    expect(boundsOf(editor.doc.shapes[0])).toEqual({ x: 40, y: 30, width: 80, height: 60 })
    await act(async () => editor.setStyle({ color: 'ok' }))
    expect(editor.doc.shapes[0].color).toBe('ok')
    await act(async () => editor.undoEdit())
    expect(editor.doc.shapes[0].color).toBe('danger')
    await act(async () => editor.undoEdit())
    expect(boundsOf(editor.doc.shapes[0]).x).toBe(20)
  })
  it('cancels the first finger drawing when the second finger starts a pinch', async () => {
    await act(async () => editor.chooseTool('marker'))
    await pointer('pointerdown', 100, 100, 1)
    expect(editor.doc.shapes).toHaveLength(1)
    await pointer('pointerdown', 200, 100, 2)
    expect(editor.doc.shapes).toHaveLength(0)
    await pointer('pointermove', 300, 100, 2)
    expect(editor.view.zoom).toBeGreaterThan(1)
    await pointer('pointerup', 100, 100, 1); await pointer('pointerup', 300, 100, 2)
    expect(editor.doc.shapes).toHaveLength(0)
    expect(editor.history.past).toHaveLength(0)
  })
  it('does not commit a cancelled drawing or draw into empty space outside the image', async () => {
    await pointer('pointerdown', 20, 20); await pointer('pointermove', 100, 80); await pointer('pointercancel', 100, 80)
    expect(editor.doc.shapes).toHaveLength(0)
    await pointer('pointerdown', -20, -20); await pointer('pointerup', -20, -20)
    expect(editor.doc.shapes).toHaveLength(0)
  })
  it('runs letter shortcuts on the editor while preserving normal note input keys', async () => {
    const root = harness.container.querySelector<HTMLElement>('.ia-editor')!
    root.focus()
    await act(async () => root.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true, cancelable: true })))
    expect(editor.tool).toBe('marker')
    const input = harness.container.querySelector('input')!
    input.focus()
    const key = new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true })
    await act(async () => input.dispatchEvent(key))
    expect(editor.tool).toBe('marker')
    expect(key.defaultPrevented).toBe(false)
  })
  it('undoes and redoes a whole new multiline text shape after typing several characters', async () => {
    await act(async () => editor.chooseTool('text'))
    await pointer('pointerdown', 100, 100); await pointer('pointerup', 100, 100)
    const id = editor.editingText!
    for (const text of ['中文', '中文多行\n第二行 r', '中文多行\n第二行 rnap']) {
      await act(async () => editor.save(editShape(editor.doc, id, shape => shape.kind === 'text' ? { ...shape, text } : shape)))
    }
    await act(async () => editor.finishTextEdit())
    await act(async () => editor.undoEdit())
    expect(editor.doc.shapes).toHaveLength(0)
    await act(async () => editor.redoEdit())
    expect(editor.doc.shapes).toMatchObject([{ id, kind: 'text', text: '中文多行\n第二行 rnap' }])
  })
  it('treats an existing text edit as one undo entry and discards an untouched new text box', async () => {
    await act(async () => editor.chooseTool('text'))
    await pointer('pointerdown', 100, 100); await pointer('pointerup', 100, 100)
    const id = editor.editingText!
    await act(async () => editor.save(editShape(editor.doc, id, shape => shape.kind === 'text' ? { ...shape, text: 'Original' } : shape)))
    await act(async () => editor.finishTextEdit())
    await act(async () => editor.setEditingText(id))
    for (const text of ['Changed', 'Changed again']) {
      await act(async () => editor.save(editShape(editor.doc, id, shape => shape.kind === 'text' ? { ...shape, text } : shape)))
    }
    await act(async () => editor.undoEdit())
    expect(editor.doc.shapes).toMatchObject([{ id, text: 'Original' }])
    await pointer('pointerdown', 500, 400); await pointer('pointerup', 500, 400)
    await act(async () => editor.undoEdit())
    expect(editor.doc.shapes).toMatchObject([{ id, text: 'Original' }])
    expect(editor.history.past).toHaveLength(1)
  })
  it('uses shape undo from the active text field and keeps keyboard focus in the editor', async () => {
    await act(async () => editor.chooseTool('text'))
    await pointer('pointerdown', 100, 100); await pointer('pointerup', 100, 100)
    const id = editor.editingText!
    await act(async () => editor.save(editShape(editor.doc, id, shape => shape.kind === 'text' ? { ...shape, text: '中文 rnap' } : shape)))
    const input = harness.container.querySelector('textarea')!
    await act(async () => input.focus())
    const undo = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })
    await act(async () => input.dispatchEvent(undo))
    expect(undo.defaultPrevented).toBe(true)
    expect(editor.doc.shapes).toHaveLength(0)
    expect(document.activeElement).toBe(harness.container.querySelector('.ia-editor'))
    await act(async () => editor.redoEdit())
    expect(editor.doc.shapes).toMatchObject([{ id, text: '中文 rnap' }])
  })
})
