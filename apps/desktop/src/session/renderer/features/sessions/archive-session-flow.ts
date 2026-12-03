import { createElement } from 'react';
import { messageForUser } from '@/lib/userFacingError';
import {
  canOfferDontAskAgain,
  shouldConfirm as shouldConfirmField,
  stopAsking,
} from '@renderer/features/settings/interface-confirm-preference';
import { leaveSessionView } from '@renderer/features/sessions/leave-session-view';
import { toast } from '@renderer/lib/hooks/use-toast';
import { showModal } from '@renderer/lib/modal/modal-provider';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { log } from '@renderer/utils/logger';
import type { ArchivedSessionRef } from '@shared/core/sessions/sessions';
import { ArchivedToastHint } from './archived-toast-hint';
import { tellChildrenNotReached } from './children-not-reached';
import { countSessionDescendants } from './session-descendants';
import { restoreArchivedSession } from './restore-session-flow';
import { sessionRegistry } from './stores/session-registry';

/** 「撤销」要留够看见并点到的时间;成功档 3s 是给瞥一眼的确认,不够。 */
const ARCHIVE_UNDO_DWELL_MS = 8000;

/**
 * 「归档 Agent」的唯一路径 —— spec session-graph(界面上一个会话就叫 Agent)。
 *
 * **一个动作,这几处入口**:会话列表行尾 hover 浮出的按钮、各处会话菜单(session/renderer/lib/session-menu.ts:页签、侧栏行、
 * 聊天列表里我的 agent 那一行、手机会话菜单)、命令面板(Mod+Shift+E)、键盘导航连按两次 ⌃X、引擎丢失页的那颗按钮;
 * 通讯录与 agent 设置经 lib/archiveOwnedAgent 走同一个确认框(`confirmArchive`)。
 * 人这一侧收起会话只有归档(#6949,owner 2026-10-06「那就改」):删除入口已经全部换成这一条,与 agent 的
 * `session_archive` 同一个动作。
 * ❌ 各写一份脾气 —— 那一份迟早比别人少带一样东西(实测:侧栏那两个忘了带「离开视图」,于是归档掉当前
 * 打开的会话之后,右边永久停在「正在准备文件…」)。
 *
 * 标签一律是「归档 Agent」/ Archive agent(2026-11-29 口径:一个会话就是一个 Agent;取代 11-16 的「归档会话」)。
 *
 * 范围由确认框里**一个勾选**说:「连同 N 条子会话一起归档」。子会话只有 spawn 出来的那种
 * ([[session-descendants]]);fork 与它的来源是平行同级,不在其中。
 */

/** 归档前问不问,由 `interface.confirmBeforeArchive` 说了算(出厂 = 问)。 */
function shouldConfirm(): boolean {
  return shouldConfirmField('confirmBeforeArchive');
}

function stopAskingBeforeArchive(): void {
  stopAsking('confirmBeforeArchive', {
    logTag: '[gugu-archive]',
    title: translateSessionMessage('session.archiveDontAskAgainFailed'),
    description: translateSessionMessage('session.archiveDontAskAgainFailedHint'),
  });
}

/**
 * 确认之后真正归档的那一步。自带确认形态的入口(键盘连按两次 ⌃X:两次按键就是确认)直接调它;
 * 其余入口经 `requestArchiveSession` 先问。
 *
 * fail-loud:每一条「归档没发生」的路径都要留下话,❌ 点了没反应。
 */
export function archiveSessionNow(args: { projectId: string; sessionId: string; withChildren: boolean; removeSocialIdentity?: boolean }): void {
  const { projectId, sessionId, withChildren, removeSocialIdentity = true } = args;
  const manager = sessionRegistry.get(sessionId);
  if (!manager) {
    log.error('[gugu-archive] 会话未挂载,无法归档', { sessionId });
    return;
  }
  manager.archiveSession(sessionId, { withChildren, removeSocialIdentity }).then(
    ({ archived, unreached }) => {
      // 只在归档**真的成功**之后走 —— ❌ 把人送走再让这条会话在原处活着。
      leaveSessionView(projectId, sessionId);
      offerUndo(archived);
      tellChildrenNotReached(unreached);
    },
    (error: unknown) => {
      log.error('[gugu-archive] 归档会话失败', { sessionId, error: String(error) });
      toast({
        title: translateSessionMessage('session.archiveTaskFailed'),
        description: messageForUser(error),
        variant: 'destructive',
      });
    }
  );
}

/**
 * 归档要有去处(spec session-page-flows,#6083):提示里说得出「在会话历史里能找回」(那四个字点了就过去,ArchivedToastHint),
 * 并给**一次**「撤销」。
 * 撤销按主进程报回的清单原样放回 —— 点名的那条与勾了范围时一起收走的子会话,一条不多一条不少;
 * 走 [[restore-session-flow]] 那条唯一路径。❌ 渲染侧自己猜范围:子会话可能在别的机器上,这里数不全。
 */
function offerUndo(archived: ArchivedSessionRef[]): void {
  if (archived.length === 0) return;
  let undone = false;
  toast({
    title: translateSessionMessage('session.archivedToast'),
    description: createElement(ArchivedToastHint),
    duration: ARCHIVE_UNDO_DWELL_MS,
    action: {
      label: translateSessionMessage('session.archiveUndo'),
      onClick: () => {
        // 一次:提示还挂着时连点两下,第二下不该再跑一遍恢复。
        if (undone) return;
        undone = true;
        void undoArchive(archived);
      },
    },
  });
}

async function undoArchive(archived: ArchivedSessionRef[]): Promise<void> {
  try {
    for (const ref of archived) await restoreArchivedSession(ref);
  } catch (error) {
    // 撤销没成的话,东西还在归档里 —— 出路是会话历史,提示里指过去。
    log.error('[gugu-archive] 撤销归档失败', { archived, error: String(error) });
    toast({
      title: translateSessionMessage('session.archiveUndoFailed'),
      description: messageForUser(error),
      variant: 'destructive',
    });
  }
}

export function requestArchiveSession(args: { projectId: string; sessionId: string }): void {
  const { projectId, sessionId } = args;
  if (!sessionRegistry.get(sessionId)?.sessions.has(sessionId)) {
    log.error('[gugu-archive] 要归档的会话不在列表里', { sessionId });
    return;
  }
  // 子会话可能在别的机器上:名下有几条要全表数,否则这个勾选永远不出现。主进程的归档本来就按边跨机器收,
  // 别处的孩子由它们自己那张表收到归档事件后移行。
  const childCount = countSessionDescendants(sessionRegistry.allSessions(), sessionId);

  confirmArchive({
    childCount,
    proceed: (withChildren, removeSocialIdentity) => archiveSessionNow({ projectId, sessionId, withChildren, removeSocialIdentity }),
  });
}

/**
 * 归档前的那一问 —— 归档的**唯一**确认框(含「不再询问」、子会话勾选、「同时移出群和通讯录」勾选)。
 * 本机会话、别的机器上的会话(#6264)、通讯录 / agent 设置 / 消息列表按 agent 归档(lib/archiveOwnedAgent)、
 * 手机会话菜单都走这一问 —— 同一个动作、同一条确认,只是「真的归档」那一步落在不同的地方。
 *
 * 不问(「不再询问」关掉了确认)就按这个框的默认值走:不连子会话,移出群和通讯录 —— 和直接按确认同一个结果
 * (#3366:关了询问,归档的 agent 却还留在通讯录里)。没有会话可归档的孤儿身份(`identity: 'only'`)永远要问。
 */
export function confirmArchive(args: {
  childCount: number;
  /**
   * 标题与确认钮;缺省是「归档 Agent」。Agent 历史一次归档几条时带条数 / 范围(「归档 gugu 项目里的 12 个 Agent」,
   * 设计稿第 2 稿),框还是这一个 —— 勾选、不再询问、默认值一样不少。
   */
  title?: string;
  confirmLabel?: string;
  /** 说的是谁;缺省是通用的那一句。 */
  description?: string;
  /** `'choice'`:用户勾选;`'only'`:孤儿身份只可移除;`'keep'`:退役助理保留身份,不显示移除选项。 */
  identity?: 'choice' | 'only' | 'keep';
  proceed: (withChildren: boolean, removeSocialIdentity: boolean) => void;
  onCancel?: () => void;
}): void {
  const { childCount, title, confirmLabel, description, identity = 'choice', proceed, onCancel } = args;
  if (identity !== 'only' && !shouldConfirm()) {
    proceed(false, identity !== 'keep');
    return;
  }

  showModal('confirmActionModal', {
    title: title ?? translateSessionMessage('session.archiveTaskTitle'),
    description: description ?? translateSessionMessage('session.archiveSessionDescription'),
    confirmLabel: confirmLabel ?? translateSessionMessage('session.archiveTaskConfirm'),
    variant: 'default',
    option: identity === 'keep' ? undefined : { label: translateSessionMessage('session.archiveRemoveSocialIdentity'), defaultChecked: true, disabled: identity === 'only' },
    // 名下没有子会话时不摆这个勾选 —— 勾了也不改变结果的开关比没有更坏。
    scopeLabel:
      childCount > 1
        ? translateSessionMessage('session.archiveSessionWithChildren', { count: childCount })
        : childCount === 1
          ? translateSessionMessage('session.archiveSessionWithChildrenOne')
          : undefined,
    dontAskAgainLabel: identity !== 'only' && canOfferDontAskAgain()
      ? translateSessionMessage('session.archiveDontAskAgain')
      : undefined,
    onSuccess: ({ dontAskAgain, scopeChecked, optionChecked }) => {
      // 先落偏好再归档:归档会把这一行从列表里收起、连带卸掉触发它的组件,顺序反过来就赌一个正在
      // 消失的调用栈还能把设置写完。
      if (dontAskAgain) stopAskingBeforeArchive();
      proceed(childCount > 0 && scopeChecked, identity === 'keep' ? false : optionChecked);
    },
    onClose: onCancel,
  });
}
