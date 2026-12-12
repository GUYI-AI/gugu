import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { pinchZoom } from '@/session/shared/preview/pinch-zoom'
import { addShape, boundsOf, boxBetween, commit, cropDocument, deleteShape, editShape, hitTest, inside, newHistory, redo, transformShape, undo, type AnnotateColor, type AnnotateDocument, type AnnotateTool, type Box, type Point, type Shape } from './annotateModel'

type View = { zoom: number; x: number; y: number }
type Gesture =
  | { kind: 'pan'; start: Point; view: View }
  | { kind: 'pinch'; center: Point; distance: number; view: View }
  | { kind: 'shape'; base: AnnotateDocument; shape: Shape; start: Point; bounds: Box; anchor?: Point }
  | { kind: 'draw'; base: AnnotateDocument; start: Point; shape: Shape }
  | { kind: 'crop'; base: AnnotateDocument; start: Point }

const clientPoint = (event: ReactPointerEvent) => ({ x: event.clientX, y: event.clientY })
const centerOf = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
// A pop-out editor has its own key events and cross-window elements are recognised by shape.
const elementOf = (target: EventTarget | null) => (target && 'closest' in target ? target as HTMLElement : null)
const editable = (target: EventTarget | null) => !!elementOf(target)?.closest('input,textarea,[contenteditable="true"]')
// The view after zooming to `zoom` with the picture point under `from` moved to `to` (client points; the plane sits at the
// stage centre plus the view offset).
const zoomAt = (view: View, zoom: number, from: Point, to: Point, stage: DOMRect): View => {
  const ratio = zoom / view.zoom, cx = stage.left + stage.width / 2, cy = stage.top + stage.height / 2
  return { zoom, x: to.x - cx - (from.x - cx - view.x) * ratio, y: to.y - cy - (from.y - cy - view.y) * ratio }
}
const toolKeys: Record<string, AnnotateTool | undefined> = { r: 'rect', a: 'arrow', n: 'marker', p: 'pen', t: 'text', m: 'mosaic', c: 'crop' }
const fitFor = (viewport: { width: number; height: number }, image: Pick<Box, 'width' | 'height'>) =>
  Math.max(.001, Math.min(1, (viewport.width - 32) / image.width, (viewport.height - 32) / image.height))

function startDrawing(kind: Exclude<AnnotateTool, 'crop'>, point: Point, color: AnnotateColor, lineWidth: number, scale: number): Shape {
  const style = { id: crypto.randomUUID(), color, lineWidth: lineWidth / scale }
  switch (kind) {
    case 'rect': case 'mosaic': return { ...style, kind, box: boxBetween(point, point) }
    case 'arrow': return { ...style, kind, from: point, to: point }
    case 'marker': return { ...style, kind, at: point, radius: 14 / scale, note: '' }
    case 'text': return { ...style, kind, at: point, size: 24 / scale, text: '' }
    case 'pen': return { ...style, kind, points: [point] }
  }
}

/** The viewer's picture as the editor opens: where it is drawn, and how far the person zoomed it from the viewer's initial fit. */
export type ViewerPicture = { rect: DOMRectReadOnly; zoom: number }

export function useAnnotateCanvas(initial: AnnotateDocument, viewerPicture?: () => ViewerPicture | undefined) {
  const { width: initialWidth, height: initialHeight } = initial.crop
  const [history, setHistory] = useState(() => newHistory(initial))
  const [draft, setDraft] = useState<AnnotateDocument | null>(null)
  const [cropDraft, setCropDraft] = useState<Box>()
  const [tool, setTool] = useState<AnnotateTool>('rect')
  const [color, setColor] = useState<AnnotateColor>('danger')
  const [lineWidth, setLineWidth] = useState(5)
  const [selected, setSelected] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null), [noteFocus, setNoteFocus] = useState(0)
  const [editingText, setEditingText] = useState<string | null>(null)
  const [view, setView] = useState<View>({ zoom: 1, x: 0, y: 0 })
  const [viewport, setViewport] = useState({ width: 1, height: 1 })
  const stage = useRef<HTMLDivElement>(null), vectors = useRef<HTMLCanvasElement>(null)
  const gesture = useRef<Gesture | null>(null), pointers = useRef(new Map<number, Point>()), space = useRef(false)
  const working = useRef<AnnotateDocument | null>(null)
  const doc = draft ?? history.present
  const scale = fitFor(viewport, doc.crop) * view.zoom
  const show = (next: AnnotateDocument) => { working.current = next; setDraft(next) }
  const save = (next: AnnotateDocument) => {
    if (editingText) show(next)
    else setHistory(current => commit(current, next))
  }
  const resetGesture = () => { gesture.current = null; working.current = null; setDraft(null); setCropDraft(undefined) }
  const finishTextEdit = () => {
    if (!editingText) return history.present
    const pending = draft ?? history.present
    const shape = pending.shapes.find(candidate => candidate.id === editingText)
    const next = shape?.kind === 'text' && !shape.text.trim()
      ? history.present.shapes.some(candidate => candidate.id === shape.id) ? deleteShape(pending, shape.id) : history.present
      : pending
    setHistory(current => commit(current, next))
    working.current = null; setDraft(null)
    setEditingText(null)
    return next
  }
  const undoEdit = () => {
    const newText = editingText && !history.present.shapes.some(shape => shape.id === editingText)
    const next = finishTextEdit()
    resetGesture()
    if (!newText || next !== history.present) setHistory(undo)
  }
  const redoEdit = () => { finishTextEdit(); resetGesture(); setHistory(redo) }
  const chooseTool = (next: AnnotateTool) => { finishTextEdit(); setSelected(null); setTool(next) }

  useLayoutEffect(() => {
    const element = stage.current
    if (!element) return
    const resize = () => setViewport({ width: element.clientWidth, height: element.clientHeight })
    const observer = new ResizeObserver(resize)
    observer.observe(element); resize()
    const picture = viewerPicture?.()
    if (picture) {
      // @@@viewer-picture - the editor opens on the picture where the viewer drew it, shrunk only as far as the viewer's
      // unzoomed picture needs to fit the stage (on a phone the editor's bars take height the viewer's picture had), and
      // moved only as far as it needs to sit inside the stage. The person's own viewer zoom carries over on top.
      const { rect, zoom } = picture, stageBox = element.getBoundingClientRect(), width = element.clientWidth, height = element.clientHeight
      const shrink = Math.min(1, width * zoom / rect.width, height * zoom / rect.height)
      const place = (center: number, size: number, start: number, extent: number) => {
        // Fit is decided on the ratio shrink was taken from: multiplying back (size * shrink) can land a hair over extent.
        const middle = start + extent / 2, at = middle + (center - middle) * shrink, half = size * shrink / 2
        return (shrink <= extent / size ? Math.min(Math.max(at, start + half), start + extent - half) : at) - middle
      }
      setView({
        zoom: rect.width * shrink / initialWidth / fitFor({ width, height }, { width: initialWidth, height: initialHeight }),
        x: place(rect.left + rect.width / 2, rect.width, stageBox.left, width),
        y: place(rect.top + rect.height / 2, rect.height, stageBox.top, height),
      })
    }
    return () => observer.disconnect()
  }, [viewerPicture, initialWidth, initialHeight])
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase(), mod = event.metaKey || event.ctrlKey
      const target = elementOf(event.target)
      const textUndo = editingText && mod && ['z', 'y'].includes(key) && target?.closest('.ia-text-editor')
      if (event.isComposing || (editable(target) && !textUndo)) return
      if (!target?.closest('.ia-editor') || target.closest('[aria-busy="true"]')) return
      if (textUndo) target.closest<HTMLElement>('.ia-editor')?.focus()
      if (key === ' ' || (!mod && toolKeys[key]) || ['Delete', 'Backspace'].includes(event.key) || (mod && ['z', 'y', '+', '=', '-', '0'].includes(key))) {
        event.preventDefault(); event.stopPropagation()
      }
      if (key === ' ') space.current = true
      if (mod && (key === 'z' || key === 'y')) (key === 'y' || event.shiftKey ? redoEdit : undoEdit)()
      else if (mod && ['+', '=', '-'].includes(key)) setView(v => ({ ...v, zoom: Math.max(.1, Math.min(32, v.zoom * (key === '-' ? .8 : 1.25))) }))
      else if (mod && key === '0') setView({ zoom: 1, x: 0, y: 0 })
      else if (!mod && toolKeys[key]) chooseTool(toolKeys[key])
      else if (selected && ['Delete', 'Backspace'].includes(event.key)) { save(deleteShape(history.present, selected)); setSelected(null) }
    }
    const keyup = (event: KeyboardEvent) => { if (event.key === ' ') space.current = false }
    const blur = () => { space.current = false }
    const view = stage.current!.ownerDocument.defaultView!
    view.addEventListener('keydown', keydown, true); view.addEventListener('keyup', keyup); view.addEventListener('blur', blur)
    return () => { view.removeEventListener('keydown', keydown, true); view.removeEventListener('keyup', keyup); view.removeEventListener('blur', blur) }
  })
  // Keep wheel events out of the viewer underneath; zoom the editor's picture at the cursor.
  // Keep the wheel event inside the editor. Bubbling it would zoom the hidden picture under the annotation canvas.
  useEffect(() => {
    const element = stage.current!, editor = element.closest<HTMLElement>('.ia-editor')!
    const wheel = (event: WheelEvent) => {
      event.stopPropagation()
      if (!element.contains(elementOf(event.target))) return
      event.preventDefault()
      const at = { x: event.clientX, y: event.clientY }, box = element.getBoundingClientRect()
      setView(v => zoomAt(v, pinchZoom(v.zoom, event.deltaY, .1, 32), at, at, box))
    }
    editor.addEventListener('wheel', wheel, { passive: false })
    return () => editor.removeEventListener('wheel', wheel)
  }, [])
  const pointFor = (event: ReactPointerEvent): Point => {
    const box = vectors.current!.getBoundingClientRect()
    return { x: doc.crop.x + (event.clientX - box.left) / scale, y: doc.crop.y + (event.clientY - box.top) / scale }
  }
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (editable(event.target) || !vectors.current || ![0, 1].includes(event.button)) return
    event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId)
    pointers.current.set(event.pointerId, clientPoint(event))
    if (pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()]
      resetGesture()
      gesture.current = { kind: 'pinch', center: centerOf(a, b), distance: Math.max(1, distance(a, b)), view }
      return
    }
    if (space.current || event.button === 1) { gesture.current = { kind: 'pan', start: clientPoint(event), view }; return }
    const point = pointFor(event), base = finishTextEdit()
    if (!inside(point, base.crop)) return
    const current = base.shapes.find(shape => shape.id === selected)
    if (current && current.kind !== 'mosaic') {
      const box = boundsOf(current)
      const corners = [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y }, { x: box.x, y: box.y + box.height }, { x: box.x + box.width, y: box.y + box.height }]
      const corner = corners.findIndex(p => distance(p, point) < 10 / scale)
      if (corner >= 0) { gesture.current = { kind: 'shape', base, shape: current, bounds: box, start: point, anchor: corners[3 - corner] }; return }
    }
    const hit = !event.shiftKey ? hitTest(base, point, 7 / scale) : undefined
    if (hit) {
      setSelected(hit.id)
      setColor(hit.color)
      gesture.current = { kind: 'shape', base, shape: hit, bounds: boundsOf(hit), start: point }
      return
    }
    setSelected(null)
    if (tool === 'crop') { gesture.current = { kind: 'crop', base, start: point }; return }
    const shape = startDrawing(tool, point, color, lineWidth, scale)
    gesture.current = { kind: 'draw', base, start: point, shape }
    show(addShape(base, shape))
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const action = gesture.current
    if (!action) { if (vectors.current) setHovered(hitTest(doc, pointFor(event), 7 / scale)?.id ?? null); return }
    if (!pointers.current.has(event.pointerId)) return
    pointers.current.set(event.pointerId, clientPoint(event))
    event.preventDefault(); event.stopPropagation()
    if (action.kind === 'pinch') {
      if (pointers.current.size < 2) return
      const [a, b] = [...pointers.current.values()], center = centerOf(a, b)
      const zoom = Math.max(.1, Math.min(32, action.view.zoom * distance(a, b) / action.distance))
      setView(zoomAt(action.view, zoom, action.center, center, stage.current!.getBoundingClientRect()))
      return
    }
    if (action.kind === 'pan') {
      setView({ ...action.view, x: action.view.x + event.clientX - action.start.x, y: action.view.y + event.clientY - action.start.y }); return
    }
    const point = pointFor(event)
    if (action.kind === 'crop') { setCropDraft(boxBetween(action.start, point)); return }
    if (action.kind === 'shape') {
      if (!working.current && distance(point, action.start) * scale < 1) return
      const nextBox = action.anchor ? boxBetween(action.anchor, point) : { ...action.bounds, x: action.bounds.x + point.x - action.start.x, y: action.bounds.y + point.y - action.start.y }
      if (action.anchor) { nextBox.width = Math.max(1 / scale, nextBox.width); nextBox.height = Math.max(1 / scale, nextBox.height) }
      show(editShape(action.base, action.shape.id, () => transformShape(action.shape, action.bounds, nextBox))); return
    }
    let shape = action.shape
    if (shape.kind === 'pen') shape = { ...shape, points: [...shape.points, point] }
    else if (shape.kind === 'rect' || shape.kind === 'mosaic') shape = { ...shape, box: boxBetween(action.start, point) }
    else if (shape.kind === 'arrow') shape = { ...shape, to: point }
    action.shape = shape
    show(addShape(action.base, shape))
  }
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (gesture.current?.kind === 'draw' || gesture.current?.kind === 'shape') onPointerMove(event)
    pointers.current.delete(event.pointerId)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    const action = gesture.current
    if (action?.kind === 'pinch') { if (!pointers.current.size) resetGesture(); return }
    if (action?.kind === 'crop') {
      save(cropDocument(action.base, boxBetween(action.start, pointFor(event))))
      setView({ zoom: 1, x: 0, y: 0 })
    } else if (action?.kind === 'draw' && working.current) {
      const shape = action.shape, box = boundsOf(shape)
      if (shape.kind === 'text') {
        const pending = working.current
        resetGesture(); show(pending); setSelected(shape.id); setEditingText(shape.id)
        return
      }
      if (shape.kind === 'marker' || shape.kind === 'pen' || (box.width + box.height) * scale >= 3) {
        save(working.current)
        if (shape.kind !== 'mosaic') setSelected(shape.id)
        if (shape.kind === 'marker') setNoteFocus(value => value + 1)
      }
    } else if (action?.kind === 'shape') {
      if (working.current) save(working.current)
      if (action.shape.kind === 'marker') setNoteFocus(value => value + 1)
    }
    resetGesture()
  }
  const cancelPointer = (event: ReactPointerEvent) => { pointers.current.delete(event.pointerId); resetGesture() }
  const setStyle = (next: { color?: AnnotateColor; lineWidth?: number }) => {
    if (next.color) setColor(next.color)
    if (next.lineWidth) setLineWidth(next.lineWidth)
    if (selected) save(editShape(history.present, selected, shape => shape.kind === 'mosaic' ? shape : { ...shape, ...(next.color ? { color: next.color } : {}), ...(next.lineWidth ? { lineWidth: next.lineWidth / scale } : {}) }))
  }
  return { doc, history, stage, vectors, tool, chooseTool, color, lineWidth, selected, setSelected, hovered, setHovered, noteFocus, editingText, setEditingText, finishTextEdit, scale, view, cropDraft,
    save, undoEdit, redoEdit, setStyle, onPointerDown, onPointerMove, onPointerUp, onPointerCancel: cancelPointer }
}
