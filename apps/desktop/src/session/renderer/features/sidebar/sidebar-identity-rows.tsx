import { platform } from '@/platform';
import { COPY_CONFIRMATION_MS } from '@gugu/session-shared/copy-confirmation';
import { safeFailureLine } from '../sessions/gugu-reason';
import { log } from '@renderer/utils/logger';
import { useEffect, useRef, useState } from 'react';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { cn } from '@renderer/utils/utils';
import { RowHoverCard } from '@/components/ui/RowHoverCard';
import type { RowHoverCardController } from '@/components/ui/rowHoverCardController';
import type { IdentityPlace } from './sidebar-identity-place';
import { TailValue } from './sidebar-identity-tail';

/** An identity card's rows: label and value, the whole row copies「label: value」(sidebar-identity-card.tsx). */

/** One row of an identity card: the session's name, its device or its folder. */
type IdentityRowSpec = {
  key: 'sessionName' | 'device' | 'folder';
  label: string;
  /** null = 这一格没有(文件夹不知道):写 missing 那句且不可复制。 */
  value: string | null;
  /** 卡上显示的那一份(文件夹把主目录缩成 `~`);不给就显示 value。复制出去的始终是 value。 */
  display?: string;
  /** value 为 null 时写什么。 */
  missing?: string;
  /** 放不下时保住结尾:文件夹的最后一段目录名永远露着,截掉的是前面(「~/Codebase/idc…/shop」)。 */
  keepTail?: boolean;
};

/**
 * A session's identity card (name, device, folder) on the row hover card surface, wherever a session is pointed at: its
 * sidebar row, a session link. The caller supplies where the facts come from; the card is drawn the same.
 */
export function IdentityCard({ card, rowKey, anchor, side, title, displayTitle = title, place }: {
  card: RowHoverCardController;
  rowKey: string;
  /** 取行本体。传取值函数:虚拟列表重渲染会换掉行节点,拿着旧节点定位是对着脱离文档的元素算坐标。 */
  anchor: () => Element | null;
  side?: 'top' | 'right' | 'bottom' | 'left';
  title: string;
  displayTitle?: string;
  place: IdentityPlace;
}) {
  const { translate } = useSessionMessages();
  const rows: IdentityRowSpec[] = [
    { key: 'sessionName', label: translate('identityCard.sessionName'), value: title, display: displayTitle },
    { key: 'device', label: translate('identityCard.device'), value: place.device },
    { key: 'folder', label: translate('identityCard.folder'), value: place.folder, display: place.folderDisplay ?? undefined, missing: translate('identityCard.folderUnknown'), keepTail: true },
  ];
  return (
    <RowHoverCard card={card} rowKey={rowKey} anchor={anchor} side={side}
      label={translate('identityCard.dialog', { name: displayTitle })} className="flex w-max max-w-80 flex-col py-1">
      {/* 宽度跟内容走,封顶 20rem:短名字不再拖着一大截空白(owner 2026-10-16 实看:「占的留白太多了」);
          16rem 时文件夹那一行只剩「~/Codebase/idcard…」,看不到是哪个目录(2026-10-27 实机),放宽一档。 */}
      {rows.map((row) => <IdentityRow key={row.key} row={row} />)}
    </RowHoverCard>
  );
}

function IdentityRow({ row }: { row: IdentityRowSpec }) {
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
    timer.current = setTimeout(() => setState(null), COPY_CONFIRMATION_MS);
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
