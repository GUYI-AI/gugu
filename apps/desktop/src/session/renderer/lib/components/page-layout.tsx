import React from 'react';
import { cn } from '@renderer/utils/utils';
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

/** 一页的数据第一次还没取回来:占住内容区画加载态,❌ 先画一句「没有…」冒充它是空的。 */
export function PageLoading() {
  const { translate } = useSessionMessages();
  return (
    <div className="flex min-h-64 items-center justify-center text-foreground-muted">
      <LoadingIndicator ariaLabel={translate('session.loading')} />
    </div>
  );
}

export function PageContent({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <div className={cn('mx-auto w-full max-w-4xl px-4', className)}>{children}</div>;
}

export function PageLayout({
  sidebar,
  wide = false,
  fill = false,
  children,
}: {
  /** 省略 = 这一页没有左边那列分栏,内容自己占满(资源库现在只有一项)。 */
  sidebar?: React.ReactNode;
  wide?: boolean;
  /** The page is as tall as the scroller even when its content is short, for a page that draws a column of its own. */
  fill?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden">
      <div className="h-full scrollbar-gutter-stable overflow-x-hidden overflow-y-auto">
        <div className={cn('mx-auto flex w-full flex-col', fill && 'min-h-full', wide ? 'px-6' : 'max-w-[1060px] px-8')}>
          {/* The menu column takes the width of its longest label (floor 7rem), not a
              fixed 13rem: with two-character Chinese labels a fixed column left a
              ~160px blank band between the menu and the page (#5265 review). */}
          <div
            className={cn(
              'grid w-full',
              fill && 'min-h-0 flex-1',
              sidebar ? 'grid-cols-[auto_minmax(0,1fr)] gap-8' : 'grid-cols-[minmax(0,1fr)]'
            )}
          >
            {sidebar}
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
