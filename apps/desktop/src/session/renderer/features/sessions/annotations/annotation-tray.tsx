import type { AnnotationConversation } from '@shared/browser-annotation';
import { NumberedChips } from '@/components/chat/SelectionChips';
import { Pencil, Trash2, X } from '@/lib/icons';
import { observer } from 'mobx-react-lite';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@renderer/lib/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/lib/ui/popover';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { AnnotationEditor } from './annotation-editor';
import { annotationPlace, sessionAnnotations, type BrowserAnnotationSelection, type SessionAnnotations } from './session-annotations';
import { annotationTargetName } from '@gugu/session-core/acp/client';

function AnnotationThumbnail({ screenshot, rect, viewport }: BrowserAnnotationSelection) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let cancelled = false;
    void createImageBitmap(screenshot).then(bitmap => {
      try {
        const surface = canvas.current;
        const context = surface?.getContext('2d');
        if (cancelled || !surface || !context) return;
        const scaleX = bitmap.width / viewport.width;
        const scaleY = bitmap.height / viewport.height;
        const x = Math.max(0, rect.x * scaleX);
        const y = Math.max(0, rect.y * scaleY);
        const width = Math.min(bitmap.width, (rect.x + rect.width) * scaleX) - x;
        const height = Math.min(bitmap.height, (rect.y + rect.height) * scaleY) - y;
        if (width <= 0 || height <= 0) return;
        const scale = Math.min(surface.width / width, surface.height / height);
        const drawnWidth = width * scale;
        const drawnHeight = height * scale;
        context.clearRect(0, 0, surface.width, surface.height);
        context.drawImage(bitmap, x, y, width, height, (surface.width - drawnWidth) / 2, (surface.height - drawnHeight) / 2, drawnWidth, drawnHeight);
      } finally {
        bitmap.close();
      }
    }).catch(() => { /* The rest of the annotation is still visible if an image fails to decode. */ });
    return () => { cancelled = true; };
  }, [screenshot, rect, viewport]);
  return <canvas ref={canvas} width={96} height={72} aria-hidden="true" className="h-9 w-12 shrink-0 rounded border border-border bg-muted" />;
}

export const AnnotationTray = observer(function AnnotationTray({ conversation, onSend, enabled, onRemove }: {
  conversation: AnnotationConversation; onSend: () => void; enabled: boolean; onRemove?: (id: string) => void;
}) {
  const draft = sessionAnnotations.forConversation(conversation);
  const { translate } = useSessionMessages();
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<string | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  useEffect(() => enabled ? draft.bindSend(onSend) : undefined, [draft, onSend, enabled]);
  useEffect(() => onRemove ? draft.bindRemove(onRemove) : undefined, [draft, onRemove]);
  const comments = draft.items.filter(item => item.kind === 'browser').map(item => ({
    id: item.id, number: item.number, sender: annotationPlace(item),
    text: item.annotation || item.text.trim() || translate('annotations.region'), item,
  }));
  const compact = comments.length === draft.items.length && draft.hasVisiblePage;
  if (!draft.items.length) return null;
  return (
    <div ref={anchor} data-composer-annotations className="col-span-full flex min-w-0 flex-wrap items-center gap-1">
      <div className={compact ? 'contents' : 'inline-flex items-center rounded-md bg-[var(--em-surface-base-selected)]'}>
        <Popover open={open} onOpenChange={next => { setOpen(next); if (!next) setSnapshot(null); }}>
          {!compact && <PopoverTrigger render={<Button type="button" variant="ghost" size="sm" className="gap-2 rounded-l-md rounded-r-none" />}>
            {translate('annotations.count', { count: draft.items.length })}
          </PopoverTrigger>}
          <PopoverContent anchor={compact ? anchor : undefined} side="top" align="start" className="max-h-[60vh] w-80 max-w-[calc(100vw-32px)] gap-0 overflow-y-auto p-0">
            <AnnotationList draft={draft} snapshot={snapshot} />
          </PopoverContent>
        </Popover>
        {!compact && <Button type="button" size="icon" variant="ghost" className="relative size-7 rounded-l-none rounded-r-md pointer-coarse:after:absolute pointer-coarse:after:-inset-y-1 pointer-coarse:after:left-0 pointer-coarse:after:-right-2"
          title={translate('annotations.deleteAll')} aria-label={translate('annotations.deleteAll')} onClick={draft.clear}>
          <X className="size-3.5" />
        </Button>}
      </div>
      {comments.length > 0 && <NumberedChips items={comments} remove={entry => draft.remove(entry.id)}
        showLabel={number => translate('annotations.locate', { number })}
        removeLabel={number => `${translate('annotations.delete')} ${number}`}
        locate={async ({ item }, button) => {
          button.focus({ preventScroll: true });
          // A closed or moved page cannot be marked at its old coordinates. Show the original crop instead.
          const shown = await draft.locatePage(item, button);
          if (shown || button.ownerDocument.activeElement !== button) return;
          setSnapshot(item.id);
          setOpen(true);
        }} />}
    </div>
  );
});


export const AnnotationList = observer(function AnnotationList({ draft, snapshot }: {
  draft: SessionAnnotations; snapshot?: string | null;
}) {
  const { translate } = useSessionMessages();
  const [editing, setEditing] = useState<string | null>(null);
  return <>
    {draft.items.map(item => {
      const place = annotationPlace(item);
      const position = item.kind === 'browser' ? item.elementTag ? `<${item.elementTag}>` : item.selector ?? translate('annotations.region')
        : item.kind === 'message' || item.kind === 'file' ? '' : [item.oldLine === undefined ? null : translate('annotations.oldLine', { line: item.oldLine }),
          item.newLine === undefined ? null : translate('annotations.newLine', { line: item.newLine })].filter(Boolean).join(translate('annotations.lineSeparator'));
      return (
      <div key={item.id} data-located={snapshot === item.id || undefined}
        ref={node => { if (node && snapshot === item.id) node.scrollIntoView({ block: 'nearest' }); }}
        className="flex flex-col gap-2 border-b border-border px-3 py-3 last:border-b-0 data-located:bg-[var(--live-soft)]">
        <div className="flex min-w-0 items-center gap-2 text-xs text-foreground-muted">
          {item.kind === 'browser' && <AnnotationThumbnail {...item} />}
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className="gg-quote-number">{item.number}</span>
              <span className="min-w-0 truncate" title={place}>{annotationTargetName(place)}</span>
            </div>
            {position && <span className="block truncate">{position}</span>}
          </div>
          <Button type="button" variant="ghost" size="icon" className="relative size-7 pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1 pointer-coarse:after:-inset-y-2" aria-label={translate('annotations.edit')}
            onClick={() => setEditing(item.id)}><Pencil className="size-3.5" /></Button>
          <Button type="button" variant="ghost" size="icon" className="relative size-7 pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1 pointer-coarse:after:-inset-y-2" aria-label={translate('annotations.delete')}
            onClick={() => draft.remove(item.id)}><Trash2 className="size-3.5" /></Button>
        </div>
        {item.text && <blockquote className="line-clamp-3 whitespace-pre-wrap text-xs text-foreground-muted">{item.text}</blockquote>}
        {editing === item.id ? (
          <AnnotationEditor inList needsText={item.kind !== 'browser'} initialValue={item.annotation} onEdit={value => draft.update(item.id, value)}
            onSave={value => { draft.update(item.id, value); setEditing(null); }} onCancel={() => setEditing(null)} />
        ) : <p className="whitespace-pre-wrap break-words text-sm">{item.annotation}</p>}
      </div>
      );
    })}
  </>;
});
