import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Ellipsis, Trash2 } from '@/lib/icons';
import { Sheet } from '@/components/ui/Sheet';
import { SheetPopup, useBackLayer } from '@/components/ui/sheetStack';
import { ModalClose } from '@/components/ui/ModalClose';
import { ModalSurfaceProvider } from '@renderer/lib/modal/modal-surface';
import { Button } from '@renderer/lib/ui/button';
import { Dialog, DialogContent, DialogContentArea, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@renderer/lib/ui/dropdown-menu';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

type Confirmation = {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  variant?: 'default' | 'destructive';
};

const ConfirmContext = createContext({
  ask: (_request: Confirmation): Promise<boolean> => Promise.resolve(false),
  confirming: false,
});

export function useMarketDetailConfirmation() {
  return useContext(ConfirmContext).ask;
}

export function useMarketDetailConfirming() {
  return useContext(ConfirmContext).confirming;
}

export function useMarketDetailQueue<T>() {
  type Request = { value: T; settle: (answer: boolean) => void };
  const [active, setActive] = useState<Request | null>(null);
  const queue = useRef<Request[]>([]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const pending of queue.current.splice(0)) pending.settle(false);
    };
  }, []);

  const enqueue = (value: T) => new Promise<boolean>((settle) => {
    if (!mounted.current) {
      settle(false);
      return;
    }
    const next = { value, settle };
    queue.current.push(next);
    if (queue.current.length === 1) setActive(next);
  });
  const finish = (answer: boolean) => {
    if (queue.current[0] !== active) return;
    queue.current.shift()?.settle(answer);
    setActive(queue.current[0] ?? null);
  };
  return { active, enqueue, finish };
}

/** Gives `useMarketDetailConfirmation` its dialog, one question at a time; outside a detail dialog too (an App's market page). */
export function MarketDetailConfirmations({ children }: { children: ReactNode }) {
  const { translate } = useSessionMessages();
  const { active, enqueue, finish } = useMarketDetailQueue<Confirmation>();
  const request = active?.value;
  const cancel = () => finish(false);
  useBackLayer(cancel, !!request);
  return (
    <ConfirmContext.Provider value={{ ask: enqueue, confirming: !!request }}>
      {children}
      {request && (
        <Dialog open onOpenChange={(open) => { if (!open) cancel(); }}>
          <DialogContent finalFocus className="rounded-2xl bg-background sm:max-w-[480px]" data-testid="market-detail-confirmation">
            <DialogHeader>
              <DialogTitle>{request.title}</DialogTitle>
            </DialogHeader>
            <DialogContentArea>
              <DialogDescription render={<div />} className="whitespace-pre-line">{request.description}</DialogDescription>
            </DialogContentArea>
            <DialogFooter>
              <Button variant="outline" onClick={cancel}>{translate('common.cancel')}</Button>
              <Button variant={request.variant ?? 'default'} onClick={() => finish(true)} data-testid="market-detail-confirm">{request.confirmLabel}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </ConfirmContext.Provider>
  );
}

export function MarketDetailDialog({ onClose, titleId, finalFocus, fixed, width = "min(704px, 100%)", children }: {
  onClose: () => void;
  /** Narrower for a page of label and value rows: across the market's width a value sits too far from its label. */
  width?: string;
  titleId?: string;
  finalFocus?: () => HTMLElement | false;
  fixed?: { width: string; height: string };
  children: ReactNode;
}) {
  const opener = useRef(typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const parent = useContext(SheetPopup);
  const returnFocus = () => {
    const source = opener.current;
    // When both sheets were opened together, the opener was on the page below the market, not in it.
    return source?.isConnected && (!parent || parent.contains(source)) ? source : (parent ?? false);
  };
  return (
    <Sheet onClose={onClose} titleId={titleId} testId="market-detail-dialog" dimNested
      desktopWidth={fixed?.width ?? width} desktopHeight={fixed?.height} desktopMaxHeight="calc(100dvh - 32px)"
      finalFocus={finalFocus ?? returnFocus}>
      {/* A dialog asked for from this card sits on it with no backdrop of its own (it is nested): the card dims itself. */}
      <div className={`relative flex min-h-0 flex-col [[data-nested-dialog-open]>&]:after:absolute [[data-nested-dialog-open]>&]:after:inset-0 [[data-nested-dialog-open]>&]:after:z-20 [[data-nested-dialog-open]>&]:after:rounded-[var(--radius-dialog)] [[data-nested-dialog-open]>&]:after:bg-[var(--bg-overlay-modal)] ${fixed ? "h-full" : ""}`}>
        <ModalClose floating onClose={onClose} />
        <ModalSurfaceProvider>
          <MarketDetailConfirmations>{children}</MarketDetailConfirmations>
        </ModalSurfaceProvider>
      </div>
    </Sheet>
  );
}

export function MarketDetailCard({
  titleId, name, publisher, icon, actions, devices, facts, subtitle, notice, onUninstall, uninstallLabel, children,
}: {
  titleId?: string;
  name: string;
  publisher?: string;
  icon: ReactNode;
  actions?: ReactNode;
  devices?: ReactNode;
  facts?: readonly { label: string; value: ReactNode }[];
  subtitle?: ReactNode;
  notice?: ReactNode;
  onUninstall?: () => void;
  /** `onUninstall`'s words, where nothing on a computer is uninstalled. */
  uninstallLabel?: string;
  children?: ReactNode;
}) {
  const { translate } = useSessionMessages();
  const details = (
    <>
      {!!facts?.length && (
        <dl className="flex flex-wrap divide-x divide-border rounded-2xl border border-border py-3 text-center">
          {facts.map(({ label, value }) => (
            <div key={label} className="flex min-w-20 flex-1 flex-col-reverse gap-1 px-2">
              <dt className="text-xs text-foreground-muted">{label}</dt>
              <dd className="font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {children}
    </>
  );
  return (
    <>
      <div data-slot="dialog-header" className="relative shrink-0 pt-6 pr-16 pl-6">
        <div className="flex min-w-0 gap-4">
          <div className="size-[68px] shrink-0 overflow-hidden rounded-2xl [&>*]:!size-full">{icon}</div>
          <div className="min-w-0">
            <DialogTitle id={titleId} className="break-words text-xl font-semibold">{name}</DialogTitle>
            {publisher && <p className="mt-1 text-sm text-foreground-muted">{publisher}</p>}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {actions}
              {devices}
              {onUninstall && (
                <DropdownMenu>
                  <DropdownMenuTrigger render={<Button variant="outline" size="icon" aria-label={translate('common.more')} data-testid="market-detail-more" />}>
                    <Ellipsis aria-hidden />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem variant="destructive" onClick={onUninstall} data-testid="market-detail-uninstall">
                      <Trash2 aria-hidden />
                      {uninstallLabel ?? translate('apps.uninstallAction')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </div>
        </div>
      </div>
      <div className="min-h-0 space-y-6 overflow-y-auto overscroll-y-contain px-6 pt-5 pb-6">
        {notice}
        {subtitle && <div className="leading-relaxed text-foreground-muted [&_p:first-child]:mt-0 [&_p:last-child]:mb-0">{subtitle}</div>}
        {details}
      </div>
    </>
  );
}
