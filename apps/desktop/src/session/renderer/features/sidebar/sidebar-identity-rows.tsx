import { platform } from '@/platform';
import { safeFailureLine } from '../sessions/gugu-reason';
import { log } from '@renderer/utils/logger';
import { useEffect, useRef, useState } from 'react';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { cn } from '@renderer/utils/utils';
import type { IdentityRowSpec } from './sidebar-identity-place';
import { TailValue } from './sidebar-identity-tail';

/** One row of an identity card (sidebar-identity-card.tsx): label and value, the whole row copies「label: value」. */

const COPIED_MS = 1600;

export function IdentityRow({ row }: { row: IdentityRowSpec }) {
  const { translate } = useSessionMessages();
  const copiedLabel = translate('identityCard.copied');
  const [state, setState] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  const flash = (next: string) => {
    setState(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState(null), COPIED_MS);
  };

  const copy = async () => {
    if (row.value === null) return;
    try {
      // 带上标签:「Agent 名：X」。分隔符取文案(中文全角「：」,英文「: 」),拼接在这里做 ——
      // ❌ 把会话标题当插值参数塞进文案模板:标题是用户写的任意文字。
      await platform.writeClipboardText(`${row.label}${translate('identityCard.copyKeySeparator')}${row.value}`);
      flash(copiedLabel);
    } catch (error) {
      log.error({ error }, 'sidebar identity copy failed');
      flash(safeFailureLine(String((error as Error)?.message ?? error)));
    }
  };

  // 标签与值同一个字号(owner 2026-09-21:「文字大小不统一」)。标签栏同宽,两行的值左缘对齐;
  // 宽度放得下最长的「Agent 名」即可 —— 原先按「Session ID」留的 5rem,那一行已经没了。
  const labelClass = 'w-16 shrink-0 whitespace-nowrap text-left text-sm leading-5 text-foreground-muted';
  const valueClass = cn('min-w-0 truncate text-left text-sm leading-5', row.value === null && 'text-foreground-passive');

  if (row.value === null) {
    return (
      <div data-identity-row={row.key} className="flex items-center gap-2 px-3 py-1">
        <span className={labelClass}>{row.label}</span>
        <span className={valueClass}>{row.missing}</span>
      </div>
    );
  }

  return (
    <button
      type="button"
      data-identity-row={row.key}
      data-copy-state={state === null ? 'idle' : state === copiedLabel ? 'copied' : 'failed'}
      aria-label={translate('identityCard.copy', { label: row.label })}
      onClick={(event) => {
        // 行本身是会话的点击目标;这里的点击只是复制,❌ 顺带把会话打开或把卡关掉。
        event.stopPropagation();
        void copy();
      }}
      className="flex w-full cursor-pointer items-center gap-2 px-3 py-1 text-left hover:bg-row-hover active:bg-row-press focus-visible:bg-row-hover"
    >
      <span className={labelClass}>{row.label}</span>
      {/* 反馈就地替换值:值与反馈叠在同一格,值只是藏起来仍占着宽,所以点完卡不变窄。 */}
      <span className="grid min-w-0 grid-cols-1">
        {row.keepTail ? (
          <TailValue text={row.display ?? row.value} className={cn('col-start-1 row-start-1', state !== null && 'invisible')} />
        ) : (
          <span className={cn(valueClass, 'col-start-1 row-start-1', state !== null && 'invisible')}>{row.display ?? row.value}</span>
        )}
        <span aria-live="polite" className="min-w-0 whitespace-normal break-words text-left text-sm leading-5 col-start-1 row-start-1 text-foreground-muted">
          {state}
        </span>
      </span>
    </button>
  );
}
