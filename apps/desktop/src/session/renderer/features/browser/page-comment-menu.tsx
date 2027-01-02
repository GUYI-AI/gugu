import { ChevronDown, Eye, EyeOff, MessageSquare, ArrowUp, Trash2 } from '@/lib/icons';
import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { Button } from '@renderer/lib/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/lib/ui/popover';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { AnnotationList } from '../sessions/annotations/annotation-tray';
import type { SessionAnnotations } from '../sessions/annotations/session-annotations';

const row = 'justify-start gap-2 px-3 pointer-coarse:h-10';

/** A full-screen page covers its composer. Send through that composer so approval, uploads and failures stay identical. */
export const PageCommentMenu = observer(function PageCommentMenu({ draft, hidden, toggle, busy, clear }: {
  draft: SessionAnnotations; hidden: boolean; toggle: () => void; busy: boolean; clear: () => void;
}) {
  const { translate } = useSessionMessages();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState(false);
  function run(action: () => void) {
    setOpen(false);
    setList(false);
    action();
  }
  return <Popover open={open} onOpenChange={value => { setOpen(value); if (!value) setList(false); }}>
    <PopoverTrigger render={<Button type="button" data-page-comment-menu variant="ghost" size="sm"
      className="h-[26px] shrink-0 gap-1 rounded-sm bg-[var(--live-soft)] px-2 text-[var(--live-fg)]" />}>
      <MessageSquare className="size-3.5" />{translate('annotations.mode')}<ChevronDown className="size-3.5" />
    </PopoverTrigger>
    <PopoverContent menu align="end" data-occludes-browser-page data-browser-annotation-controls
      className={list ? 'max-h-[60vh] w-80 max-w-[calc(100vw-32px)] gap-0 overflow-y-auto p-0' : 'min-w-40 gap-1 p-1'}>
      {list ? <AnnotationList draft={draft} /> : <>
        <Button variant="ghost" type="button" size="sm" className={row} disabled={busy || !draft.canSend}
          title={draft.canSend ? undefined : translate('annotations.sendUnavailable')} data-send-comments onClick={() => run(draft.send)}>
          <ArrowUp className="size-4" />{translate('annotations.send')}
        </Button>
        <Button variant="ghost" type="button" size="sm" className={row} onClick={() => setList(true)}>
          <MessageSquare className="size-4" />{translate('annotations.all')}
        </Button>
        <Button variant="ghost" type="button" size="sm" className={row} onClick={() => run(toggle)}>
          {hidden ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          {translate(hidden ? 'annotations.showMarkers' : 'annotations.hideMarkers')}
        </Button>
        <Button variant="ghost" type="button" size="sm" className={row} disabled={busy} onClick={() => run(clear)}>
          <Trash2 className="size-4" />{translate('annotations.deleteAll')}
        </Button>
      </>}
    </PopoverContent>
  </Popover>;
});
