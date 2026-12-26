import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { X } from '@/lib/icons';
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

/** `picture`: a face COLLAGE_PX across. */
export type CollageFace = { key: string; label: string; picture: ReactNode };
export const MAX_FACES = 8;
export const COLLAGE_PX = 160;

/** Strip `index` of `count`: what of the circle it shows, and its picture moved so that the strip shows the middle of the face. */
function strip(index: number, count: number) {
  const width = 100 / count;
  return {
    // 1px under the next strip, so no line of background shows between two.
    clipPath: `inset(0 calc(${100 - width * (index + 1)}% - 1px) 0 ${width * index}%)`,
    // A little larger: a round picture, moved, would leave a notch at the circle's top and bottom.
    transform: `translateX(${(width * (index + 0.5) - 50) * 0.62}%) scale(1.05)`,
  };
}

/**
 * @@@face-collage - the picked materials as a row of faces; `joined` makes one face of them, a strip from each. The row
 * keeps its place under the collage, so each strip starts from where its face stands and flies to its own.
 */
export function FaceCollage({ faces, joined, onRemove }: { faces: readonly CollageFace[]; joined: boolean; onRemove: (key: string) => void }) {
  const { translate } = useSessionMessages();
  const still = usePrefersReducedMotion();
  const row = useRef<HTMLDivElement>(null);
  const collage = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!joined || still) return;
    const to = collage.current!.getBoundingClientRect();
    const starts = row.current!.querySelectorAll('.mk-face-picture');
    collage.current!.querySelectorAll('.mk-face-strip').forEach((element, index) => {
      const from = starts[index]!.getBoundingClientRect();
      const timing: KeyframeAnimationOptions = { duration: 600, delay: index * 30, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'backwards' };
      element.animate({
        transform: [`translate(${from.x + from.width / 2 - to.x - to.width / 2}px, ${from.y + from.height / 2 - to.y - to.height / 2}px) scale(${from.width / to.width})`, 'none'],
        clipPath: ['inset(0 0% 0 0%)', strip(index, starts.length).clipPath],
      }, timing);
      element.firstElementChild!.animate({ transform: ['none', strip(index, starts.length).transform] }, timing);
    });
  }, [joined, still]);
  return (
    <div className="mk-faces" data-joined={joined || undefined} data-testid="expert-forge-faces">
      <div ref={row} className="mk-faces-row" data-many={faces.length > 6 || undefined}>
        {faces.map((face) => (
          <div key={face.key} className="mk-face" data-material={face.key}>
            <div className="mk-face-picture"><div>{face.picture}</div></div>
            <div className="mk-face-label">
              <span className="truncate" title={face.label}>{face.label}</span>
              <button type="button" aria-label={translate('forge.remove', { name: face.label })} onClick={() => onRemove(face.key)}>
                <X className="size-3" aria-hidden />
              </button>
            </div>
          </div>
        ))}
      </div>
      {joined && (
        <div ref={collage} className="mk-collage" style={{ width: COLLAGE_PX, height: COLLAGE_PX }} aria-hidden data-testid="expert-forge-collage">
          {faces.map((face, index) => {
            const { clipPath, transform } = strip(index, faces.length);
            return <div key={face.key} className="mk-face-strip" style={{ clipPath }}><div style={{ transform }}>{face.picture}</div></div>;
          })}
        </div>
      )}
    </div>
  );
}
