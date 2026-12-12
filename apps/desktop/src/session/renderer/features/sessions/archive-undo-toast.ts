import type { ReactNode } from 'react';
import { toast } from '@renderer/lib/hooks/use-toast';
import { translateSessionMessage } from '@renderer/localization/locale-store';

/** 「撤销」要留够看见并点到的时间;成功档 3s 是给瞥一眼的确认,不够。 */
const ARCHIVE_UNDO_DWELL_MS = 8000;

/**
 * 归档要有去处(spec session-page-flows,#6083):提示里说得出「在会话历史里能找回」(那四个字点了就过去,ArchivedToastHint),
 * 并给**一次**「撤销」。
 * 一次明确的操作只提示一次，条数和恢复闭包由调用者按主进程回执提供，不能拿原始选区推断；
 * 归档历史面板与单项入口共用这条提示，不把各自提交的操作在时间上合并。
 */
export function offerArchiveUndo(count: number, onUndo: () => void | Promise<void>, description?: ReactNode): void {
  if (count === 0) return;
  let undone = false;
  toast({
    title: count === 1
      ? translateSessionMessage('session.archivedToast')
      : translateSessionMessage('sessionHistory.archivedMany', { count }),
    description,
    duration: ARCHIVE_UNDO_DWELL_MS,
    action: {
      label: translateSessionMessage('session.archiveUndo'),
      onClick: () => {
        // 一次:提示还挂着时连点两下,第二下不该再跑一遍恢复。
        if (undone) return;
        undone = true;
        void onUndo();
      },
    },
  });
}
