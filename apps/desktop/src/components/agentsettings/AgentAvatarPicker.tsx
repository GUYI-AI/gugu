import { useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@base-ui/react/button';
import { Popover, PopoverContent } from '@/components/ui/Popover';
import { agentFaceChoices } from '@/lib/identityFace';
import { randomFace, validateAgentAvatarFile } from '@/lib/agentAvatar';
import { ChevronLeft, ChevronRight, Image, Pencil, RotateCcw } from '@/lib/icons';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { toast } from '@renderer/lib/hooks/use-toast';

const pageSize = 16;
const pageCount = Math.ceil(agentFaceChoices.length / pageSize);

/** Creation keeps the choice as a draft. Details saves it immediately. */
export function AgentAvatarPicker({ children, testId, className, phone, face, busy, onFace, onFile }: {
  children: ReactNode;
  testId: string;
  className: string;
  phone?: boolean;
  face?: number;
  busy?: boolean;
  onFace: (index: number) => void;
  onFile: (file: File) => void;
}) {
  const { t } = useTranslation('agents');
  const { translate } = useSessionMessages();
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  return (
    <>
      <Popover.Root open={open} onOpenChange={next => {
        if (next) setPage(Math.floor((face ?? 0) / pageSize));
        setOpen(next);
      }}>
        <Popover.Trigger type="button" title={t('details.changePicture')} aria-label={t('details.changePicture')}
          data-testid={testId}
          className={className}>
          {children}
          <span aria-hidden className="absolute bottom-0 end-0 grid size-7 place-items-center rounded-full border border-[var(--border)] bg-[var(--bg)] text-[var(--muted-fg)]">
            <Pencil size={14} />
          </span>
        </Popover.Trigger>
        <PopoverContent side={phone ? 'bottom' : 'right'} sideOffset={phone ? 6 : 16} data-testid={`${testId}-picker`}
          className="w-[288px] max-w-[90vw] max-h-[85vh] gap-3 overflow-y-auto">
          <div className="flex items-center gap-1">
            <Popover.Title className="me-auto font-semibold">{t('details.changePicture')}</Popover.Title>
            <Button type="button" className="grid size-7 place-items-center rounded-full hover:bg-row-hover"
              aria-label={translate('session.previousFaces')} onClick={() => setPage((page + pageCount - 1) % pageCount)}>
              <ChevronLeft size={16} />
            </Button>
            <span className="text-xs tabular-nums text-[var(--muted-fg)]">{page + 1} / {pageCount}</span>
            <Button type="button" className="grid size-7 place-items-center rounded-full hover:bg-row-hover"
              aria-label={translate('session.nextFaces')} onClick={() => setPage((page + 1) % pageCount)}>
              <ChevronRight size={16} />
            </Button>
          </div>
          <div className="grid grid-cols-4 gap-2">
            {agentFaceChoices.slice(page * pageSize, (page + 1) * pageSize).map((src, i) => {
              const index = page * pageSize + i;
              return <Button key={src} type="button" disabled={busy} aria-pressed={face === index}
                aria-label={translate('session.faceNumber', { number: index + 1 })}
                className="aspect-square rounded-[var(--radius-avatar-ring)] border-2 border-transparent p-1 hover:bg-row-hover aria-pressed:border-current"
                onClick={() => { onFace(index); setOpen(false); }}>
                <img className="gg-avatar-shape size-full object-cover" src={src} alt="" />
              </Button>;
            })}
          </div>
          <div className="flex gap-1 border-t border-[var(--border)] pt-2">
            <Button type="button" disabled={busy} className="flex flex-1 items-center justify-center gap-1 rounded-lg py-2 hover:bg-row-hover"
              onClick={() => {
                const next = randomFace(face);
                onFace(next);
                setPage(Math.floor(next / pageSize));
              }}>
              <RotateCcw size={14} />{translate('session.randomFace')}
            </Button>
            <Button type="button" disabled={busy} className="flex flex-1 items-center justify-center gap-1 rounded-lg py-2 hover:bg-row-hover"
              onClick={() => { setOpen(false); fileInput.current?.click(); }}>
              <Image size={14} />{translate('session.localFace')}
            </Button>
          </div>
        </PopoverContent>
      </Popover.Root>
      <input hidden data-avatar-file="" data-testid={`${testId}-input`} ref={fileInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp"
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          const error = validateAgentAvatarFile(file);
          if (error) toast({ title: error, tier: 'warning' });
          else onFile(file);
        }} />
    </>
  );
}
