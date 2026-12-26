import { Check, Trash2, X } from '@/lib/icons';
import { useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from 'react';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { isImeComposing } from '@/lib/ime';
import { cn } from '@renderer/utils/utils';

/** An annotation's number, the same disc on the page, beside a diff line and in the box. */
export const annotationNumberClass = 'flex shrink-0 items-center justify-center rounded-full bg-[var(--live-light)] text-xs tabular-nums text-[var(--color-white)]';
/** Where the box stands: its foot above what it is about, growing upwards; at the top of the page it grows down instead. */
export const annotationAboveClass = 'pointer-events-none flex flex-col *:pointer-events-auto *:mt-auto *:shrink-0';
const boxButtonClass = 'size-7 shrink-0 pointer-coarse:size-10';
/** The words as they are saved: one line, no edge space. */
const saved = (text: string) => text.trim().replace(/\s*\n\s*/g, ' ');

/** The anchored editor used for a new selection or an existing numbered annotation. */
export function AnnotationEditor({ ref, number, initialValue = '', busy = false, needsText = false, inList = false, onEdit, onSave, onCancel, onRemove }: {
  /** For a cancelling key pressed outside the box. */
  ref?: Ref<{ cancel: () => void }>;
  number?: number;
  initialValue?: string;
  busy?: boolean;
  /** Without words there is nothing to save. Only a marked place on a page may go without. */
  needsText?: boolean;
  /** Drawn inside the list of comments, which is already a raised box and shows the number. */
  inList?: boolean;
  /** An existing comment takes its words as they are typed, so a send from anywhere has them; cancel gives back the words it had. */
  onEdit?: (text: string) => void;
  onSave: (text: string) => void;
  onCancel: () => void;
  onRemove?: () => void;
}) {
  const { translate } = useSessionMessages();
  const [text, setText] = useState(initialValue);
  const [before] = useState(initialValue);
  const cancel = () => { onEdit?.(before); onCancel(); };
  useImperativeHandle(ref, () => ({ cancel }));
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => field.current?.setSelectionRange(field.current.value.length, field.current.value.length), []);
  // Measured, not `field-sizing`: the iPhones we support do not all have it.
  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${node.scrollHeight}px`;
  }, [text]);
  return (
    <form data-annotation-editor className={cn('flex min-h-10 w-full min-w-0 cursor-auto items-end gap-2 rounded-xl border border-border bg-background px-2 py-1 pointer-coarse:min-h-12 pointer-coarse:gap-1',
      !inList && 'shadow-lift')}
      onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
      onKeyDown={event => {
        if (isImeComposing(event)) {
          if (event.key === 'Enter') event.preventDefault();
          return;
        }
        if (event.key === 'Escape') { event.stopPropagation(); cancel(); }
        if (event.key === 'Enter' && event.target instanceof HTMLTextAreaElement) { event.preventDefault(); event.currentTarget.requestSubmit(); }
      }}
      onSubmit={event => { event.preventDefault(); if (!busy && !(needsText && !text.trim())) onSave(saved(text)); }}>
      {number === undefined ? null : <span className="flex h-7 items-center pointer-coarse:h-10"><span className={cn(annotationNumberClass, 'size-6')}>{number}</span></span>}
      <textarea ref={field} autoFocus rows={1} enterKeyHint="done" value={text} onChange={event => {
          const next = event.target.value;
          setText(next);
          // Emptied where words are required there is nothing to save, as with ✓: the comment keeps the words it had.
          onEdit?.(needsText && !next.trim() ? before : saved(next));
        }}
        placeholder={translate('annotations.placeholder')} aria-label={translate('annotations.comment')}
        className="my-1 max-h-20 min-w-0 flex-1 resize-none bg-transparent px-1 text-sm leading-5 text-foreground outline-none pointer-coarse:my-2 pointer-coarse:max-h-24 pointer-coarse:text-base pointer-coarse:leading-6" />
      {onRemove && <Button type="button" variant="ghost" size="icon" className={boxButtonClass} disabled={busy}
        aria-label={translate('annotations.delete')} title={translate('annotations.delete')} onClick={onRemove}><Trash2 className="size-3.5" /></Button>}
      <Button type="button" variant="ghost" size="icon" className={boxButtonClass} disabled={busy}
        aria-label={translate('annotations.cancel')} title={translate('annotations.cancel')} onClick={cancel}><X className="size-3.5" /></Button>
      <Button type="submit" size="icon" className={cn(boxButtonClass, 'rounded-full !border-transparent !bg-foreground !text-background')} disabled={busy || (needsText && !text.trim())}
        aria-label={translate('annotations.save')} title={translate('annotations.save')}><Check className="size-3.5" /></Button>
    </form>
  );
}

export function AnnotationMarker({ number, onClick, style }: {
  number: number;
  onClick: () => void;
  style?: CSSProperties;
}) {
  const { translate } = useSessionMessages();
  return <button type="button" data-annotation-marker={number} aria-label={translate('annotations.editMarker', { number })}
    className={cn(annotationNumberClass, 'pointer-events-auto absolute z-[1] size-6 cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:after:absolute pointer-coarse:after:-inset-2')}
    style={style} onPointerDown={event => { event.preventDefault(); event.stopPropagation(); }} onPointerUp={event => event.stopPropagation()} onClick={onClick}>
    {number}
  </button>;
}
