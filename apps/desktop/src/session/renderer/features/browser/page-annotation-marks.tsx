import type { AnnotationBox, BrowserAnnotationTarget } from '@shared/browser-annotation';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { PageComment } from '../sessions/annotations/session-annotations';

export function samePageView(at: BrowserAnnotationTarget, page: BrowserAnnotationTarget | null) {
  return !!page && page.url === at.url && page.documentTime === at.documentTime
    && at.viewport.scrollX === page.viewport.scrollX
    && at.viewport.scrollY === page.viewport.scrollY && at.viewport.width === page.viewport.width
    && at.viewport.height === page.viewport.height;
}

// A scrolling panel changes the words under a point without moving the window. Reinspect the
// exact point or drag, without taking a screenshot, before trusting saved coordinates.
export function pageProbe(item: PageComment) {
  if (item.pick) return { ...item.pick, measure: true };
  const { rect, viewport } = item;
  return { x: (rect.x + rect.width / 2) / viewport.width, y: (rect.y + rect.height / 2) / viewport.height, width: 0, height: 0, measure: true };
}

function sameBox(a: AnnotationBox, b: AnnotationBox) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function samePageTarget(at: BrowserAnnotationTarget, now: BrowserAnnotationTarget) {
  return samePageView(at, now) && at.hitPath === now.hitPath && at.selector === now.selector && at.targetPath === now.targetPath
    && at.text === now.text && sameBox(at.rect, now.rect) && at.lines?.length === now.lines?.length
    && (at.lines ?? []).every((line, i) => sameBox(line, now.lines![i]!));
}

export function pageBox({ viewport: view, rect }: BrowserAnnotationTarget, box: AnnotationBox = rect) {
  return { left: `${box.x / view.width * 100}%`, top: `${box.y / view.height * 100}%`,
    width: `${box.width / view.width * 100}%`, height: `${box.height / view.height * 100}%` };
}

/** The host draws the text runs returned by the page. A drag or an image still needs its full outline. */
export function PageHighlight({ item }: { item: BrowserAnnotationTarget }) {
  return <>
    {(!item.selector || !item.lines?.length) && <span className="gg-comment-area" style={pageBox(item)} />}
    {item.lines?.map((line, index) => <span key={index} className="gg-comment-line" style={pageBox(item, line)} />)}
  </>;
}

export function PageMarkers({ items, edit }: { items: PageComment[]; edit: (item: PageComment) => void }) {
  const { translate } = useSessionMessages();
  const occupied: { x: number; y: number }[] = [];
  return items.map(item => {
    const { rect, viewport } = item;
    // A second comment on the same element must leave its first number clickable.
    const x = Math.max(0, rect.x - 20);
    const start = Math.max(0, rect.y - 12);
    const step = start > viewport.height / 2 ? -18 : 18;
    let shift = 0;
    while (occupied.some(p => Math.abs(x - p.x) < 18 && Math.abs(start + shift - p.y) < 18)) shift += step;
    occupied.push({ x, y: start + shift });
    return <div className="gg-quote-marks" key={item.id}>
      <PageHighlight item={item} />
      <button type="button" data-annotation-marker={item.number} data-number={item.number} id={'quote-mark-' + item.id}
        aria-label={translate('annotations.editMarker', { number: item.number })}
        className="gg-quote-number gg-quote-mark pointer-coarse:after:absolute pointer-coarse:after:-inset-2"
        style={{ left: `clamp(0px, ${rect.x / viewport.width * 100}% - 20px, calc(100% - 24px))`,
          top: `clamp(0px, ${rect.y / viewport.height * 100}% - 12px + ${shift}px, calc(100% - 18px))` }}
        onPointerDown={event => { event.preventDefault(); event.stopPropagation(); }} onPointerUp={event => event.stopPropagation()}
        onClick={() => edit(item)} />
    </div>;
  });
}
