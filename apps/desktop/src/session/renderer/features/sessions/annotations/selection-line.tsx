import { useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { closeOnOutsidePress } from '@gugu/session-shared/open-layer';
import { useBackLayer } from '@/components/ui/sheetStack';
import { PhoneViewportContext } from '@/mobile/usePhoneViewport';
import type { AnnotationConversation } from '@shared/browser-annotation';
import { cn } from '@renderer/utils/utils';
import { annotationAboveClass, AnnotationEditor } from './annotation-editor';
import { sessionAnnotations, type FileAnnotationSelection, type MessageAnnotationSelection } from './session-annotations';

/**
 * The small box at a selection: the host's one input beside selected words — a message's, a file's — where the person
 * writes a comment, numbered as the conversation's draft's next; saved, it joins that draft and goes with the next send.
 * Drawn by the shell's layer (`SelectionLineLayer`), mounted once; a press or a wheel anywhere else dismisses it. While it
 * is open the words it is about stay marked (`marked`): its input takes the page's own selection away, and the person would
 * no longer see what they are writing about.
 */
type Line = { placement: 'selection' | 'bottom'; id: string; words: () => DOMRect; box: DOMRect; within: HTMLElement; container: HTMLElement | null; marked?: Range; number: number; save: (text: string) => void };
let lines: readonly Line[] = [];
const listeners = new Set<() => void>();
const changed = (next: readonly Line[]) => { lines = next; for (const listener of listeners) listener(); };

/**
 * A comment on part of a message or a file, kept inside `within`; one per element. `at` is the selected range (marked while
 * the box is open); where the selection is the system's or another frame's, the element holding it, or only a place (this
 * window's px).
 */
export function openCommentLine(conversation: AnnotationConversation, at: Range | Element | DOMRect, within: HTMLElement,
  selection: Omit<MessageAnnotationSelection, 'annotation'> | Omit<FileAnnotationSelection, 'annotation'>, container: HTMLElement | null = null,
  placement: Line['placement'] = 'selection'): void {
  const draft = sessionAnnotations.forConversation(conversation);
  const marked = 'startContainer' in at ? at : undefined;
  // A range or an element can be read again after the page moves; a bare place cannot.
  const words = 'getBoundingClientRect' in at ? () => at.getBoundingClientRect() : () => at;
  changed([...lines.filter((current) => current.within !== within), { id: crypto.randomUUID(), placement,
    words, box: within.getBoundingClientRect(), marked, within, container, number: draft.nextAnnotationNumber,
    save: (text) => { if (text) draft.add({ ...selection, annotation: text }); } }]);
}

/** Register each live range under its own document and treatment, removing only this range on unmount. */
export function markSelection(range: Range, name: string): () => void {
  const view = range.startContainer.ownerDocument!.defaultView!;
  const marks = view.CSS.highlights.get(name) ?? new view.Highlight();
  marks.add(range);
  view.CSS.highlights.set(name, marks);
  return () => { marks.delete(range); if (!marks.size) view.CSS.highlights.delete(name); };
}

/** A preview can change files or close without a pointer event. Drop just its editor, without refocusing a removed node. */
export function dismissCommentLine(within: HTMLElement): void {
  if (lines.some(line => line.within === within)) changed(lines.filter(line => line.within !== within));
}

function close(line: Line): void {
  changed(lines.filter((current) => current !== line));
  line.within.focus();
}

/** The shell's layer for selection lines, in whichever window their selection is. */
export function SelectionLineLayer() {
  const shown = useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => lines);
  return <>{shown.map((line) => createPortal(<SelectionLine line={line} />, line.container ?? line.within.ownerDocument.body, line.id))}</>;
}

function SelectionLine({ line }: { line: Line }) {
  const viewport = useContext(PhoneViewportContext);
  const inset = viewport?.viewportHeight ? Math.max(0, window.innerHeight - viewport.viewportOffsetTop - viewport.viewportHeight) : 0;
  // The box's input raises the phone's keyboard, which shortens the page and moves the words. A list scrolls to its end a
  // while after that, so with the keyboard up the words are read again on every scroll too.
  const [at, setAt] = useState(line.words);
  useEffect(() => {
    const doc = line.within.ownerDocument;
    let frame = 0;
    const read = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = line.words();
        // A row the list has dropped measures as nothing: keep the last place.
        if (next.width || next.height) setAt(next);
      });
    };
    read();
    if (inset) doc.addEventListener('scroll', read, true);
    return () => { cancelAnimationFrame(frame); doc.removeEventListener('scroll', read, true); };
  }, [line, inset]);
  useBackLayer(() => close(line), line.placement === 'bottom');
  useEffect(() => line.marked && markSelection(line.marked, 'gugu-selection-line'), [line]);
  useEffect(() => {
    const doc = line.within.ownerDocument;
    const inside = (event: Event) => Boolean((event.target as Element | null)?.closest?.('[data-selection-line]'));
    const wheel = (event: Event) => { if (!inside(event)) close(line); };
    const dismissal = closeOnOutsidePress(doc, inside, () => close(line));
    doc.addEventListener('wheel', wheel, true);
    return () => { dismissal(); doc.removeEventListener('wheel', wheel, true); };
  }, [line]);
  const { box } = line, width = line.placement === 'bottom' ? Math.min(560, window.innerWidth - 16) : Math.min(320, Math.max(0, box.width - 16));
  // The foot of the box stands above the words and above the keyboard: `box` was measured before the keyboard came up.
  const above = Math.max(0, Math.min(at.top, box.bottom, inset ? window.innerHeight - inset : Infinity) - box.top - 16);
  return <div className={cn('fixed', annotationAboveClass)} style={{
    zIndex: 'var(--z-popover)', width,
    ...(line.placement === 'bottom' ? { left: (window.innerWidth - width) / 2, bottom: `calc(${inset}px + max(8px, env(safe-area-inset-bottom)))` } : {
      left: Math.max(box.left + 8, Math.min(at.left, box.right - width - 8)),
      top: box.top + 8, height: above,
    }),
  }}>
    <div data-occludes-browser-page data-selection-line className="gugu-skin">
      <AnnotationEditor number={line.number} needsText onCancel={() => close(line)} onSave={(text) => { line.save(text); close(line); }} />
    </div>
  </div>;
}
