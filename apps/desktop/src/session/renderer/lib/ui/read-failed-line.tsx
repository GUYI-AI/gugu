import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { CircleAlert } from '@/lib/icons';
import { cn } from '@renderer/utils/utils';

// What a sentence asks for at its end, where the word beside it is that request: 「，请重试」「后重试」, "and try again".
const ASKS_AGAIN = [
  /(?:[，。,；]\s*(?:请)?(?:稍后)?|[，,]?(?:然后|后))(?:重试|再试(?:一次)?)[。.]?$/,
  /(?:[.,;]\s*(?:please\s+|then\s+)?|\s+(?:and|then|and then)\s+)(?:try again|retry)(?: later| in a moment)?\.?$/i,
];

/** The sentence without the request to retry and without its full stop: 「重试」 follows it on the same line. */
export function besideRetry(message: string): string {
  return ASKS_AGAIN.reduce((said, asks) => said.replace(asks, ''), message).replace(/[。.]$/, '');
}

export type ReadFailedMarks = { 'data-testid'?: string; 'data-refresh-failed'?: string };
export type ReadFailedLineProps = { message: string; onRetry?: () => void; center?: boolean; className?: string } & ReadFailedMarks;

/**
 * @@@read-failed - the one look of something that could not be read, on every page (❌ a button of its own size, colour or
 * place per page; ❌ red: nothing the person did went wrong). It stands where the value would (❌ an empty list drawn as if
 * read), and its retry is not a click on a row around it.
 * Desktop: a mark, one gray sentence, and 「重试」 right after its last word; a long sentence breaks in even lines, so
 * 「重试」 is never left alone on the last one.
 * What a phone also shows takes it from `@/components/ui/ReadFailedLine`, which keeps the phone's own.
 */
export function ReadFailedLine({ message, onRetry, center, className, ...rest }: ReadFailedLineProps) {
  const { t } = useTranslation('common');
  return (
    <div {...rest} role="alert" data-read-failed="" className={cn('m-0 flex min-w-0 items-start gap-2 text-left text-[length:var(--font-body)] font-normal leading-[var(--lh-body)] text-[var(--muted-fg)]', center && 'justify-center', className)}>
      <span className="grid h-[var(--lh-body)] shrink-0 place-items-center" aria-hidden="true"><CircleAlert size={16} /></span>
      <span className="min-w-0 text-balance [overflow-wrap:anywhere]">
        <span className={onRetry ? 'pe-2' : undefined}>{onRetry ? besideRetry(message) : message}</span>
        {onRetry ? (
          <Button variant="ghost" size="sm" onClick={(event) => { event.stopPropagation(); onRetry(); }}
            className="relative !-mx-[5px] !min-h-0 !px-1 !py-0 align-baseline !leading-[inherit] text-[length:inherit] text-[var(--fg)] after:absolute after:-inset-x-2 after:-inset-y-1 after:content-['']">
            {t('staleRead.retry')}
          </Button>
        ) : null}
      </span>
    </div>
  );
}
