import { Check, Copy } from '@/lib/icons'
import { COPY_CONFIRMATION_MS } from '@gugu/session-shared/copy-confirmation';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Button } from '@renderer/lib/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/lib/ui/tooltip';
import { cn } from '@renderer/utils/utils';
import { copyExternalLink } from '@renderer/lib/open-web-link';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

interface PrUrlCopyButtonProps {
  url: string;
}

export function PrUrlCopyButton({ url }: PrUrlCopyButtonProps) {
  const { translate } = useSessionMessages();
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
    },
    []
  );

  const handleCopy = async (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const copySucceeded = await copyExternalLink(url);
    if (!copySucceeded) {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
      setCopied(false);
      return;
    }

    setCopied(true);
    if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
    resetTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      resetTimerRef.current = null;
    }, COPY_CONFIRMATION_MS);
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            aria-label={translate(copied ? 'externalLink.linkCopied' : 'pr.copyLink')}
            variant="ghost"
            size="icon-xs"
            className={cn('cursor-pointer bg-background opacity-0 group-hover/header:opacity-100 group-header-kbd-focus:opacity-100 focus-visible:opacity-100', copied && 'opacity-100')}
            onClick={handleCopy}
          >
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          </Button>
        }
      />
      <TooltipContent>{translate(copied ? 'externalLink.linkCopied' : 'pr.copyLink')}</TooltipContent>
    </Tooltip>
  );
}
