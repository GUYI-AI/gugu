import { runInAction } from 'mobx';
import { createContext } from 'react';
import { setSidebarFold, sidebarFolds, type SidebarFold } from './sidebar-folds';

// #2548 ⑤ 内层栏可以收起。收钮在这一列头一行(笔的右边);收起后这一列让开,这一块正文左上角浮出「展开内层栏」,
// 这一块最左那条页签条给它让出车道(TabStripShell reserveShellRestoreLane,home-column homeColumnAway)。
// 展开钮上 ❌ 挂数:话题里叫到你的,记在左边群那一行的红数上。
//
// @@@block-fold (owner 12-01) — 收起是**这一块**的:并排的群块和它话题的块各收各的。按这一块此刻摆的是哪一类记:
// 话题(`topic`)和其余有内层栏的(`home`:群、项目、任务、示例)。一块第一次摆出一类时定下它的起始状态,之后只随这一块:
// 照最近一次在任何一块里对 home 选的(`inner`,「全局记住」:收了一个群,再去别的群也收着),❌ 回头改已经摆着的块。
// 话题也一样起始(12-01 晚 owner 撤掉了「话题一打开就收着」:在群侧栏里点一个话题,侧栏就自己收起了)。
// 一块从话题换到群再换回来,两边各自的状态都还在。都记在侧栏那份快照里(sidebar-folds),重启、更新后照样(owner 11-14);
// 块不在任何一屏上了就忘掉(重启后 `block-N` 会被再用)。
// 一块窄到放不下这一列时只那一块暂时收着,❌ 改这里记的(home-column BlockHomeColumn)。

/** What a block shows, as its column folds: a topic, or any other home. */
export type BlockFoldShape = 'topic' | 'home';

const LAST_HOME_FOLD: SidebarFold = 'inner';
const stateKey = (blockId: string, shape: BlockFoldShape, folded: boolean): SidebarFold => `block:${blockId}:${shape}:${folded ? 'folded' : 'open'}`;
const BLOCK_STATE = /^block:(.+):(topic|home):(folded|open)$/;

function stateOf(blockId: string, shape: BlockFoldShape): boolean | undefined {
  if (sidebarFolds.has(stateKey(blockId, shape, true))) return true;
  if (sidebarFolds.has(stateKey(blockId, shape, false))) return false;
  return undefined;
}

const startsFolded = (): boolean => sidebarFolds.has(LAST_HOME_FOLD);

/** The block's column is folded, for what it shows now (its own state, or the one it starts with until that is set). */
export function blockColumnFolded(blockId: string, shape: BlockFoldShape): boolean {
  return stateOf(blockId, shape) ?? startsFolded();
}

/** The first time a block shows this kind of thing: it takes its start state, its own from then on. */
export function startBlockColumn(blockId: string, shape: BlockFoldShape): void {
  if (stateOf(blockId, shape) === undefined) writeState(blockId, shape, startsFolded());
}

/** The user folds or unfolds this block's column; a home's choice is also where the next new home starts. */
export function setBlockColumnFolded(blockId: string, shape: BlockFoldShape, folded: boolean): void {
  writeState(blockId, shape, folded);
  if (shape === 'home') setSidebarFold(LAST_HOME_FOLD, folded);
}

function writeState(blockId: string, shape: BlockFoldShape, folded: boolean): void {
  runInAction(() => {
    sidebarFolds.delete(stateKey(blockId, shape, !folded));
    sidebarFolds.add(stateKey(blockId, shape, folded));
  });
}

/** Forget the state of blocks that are on no screen any more. */
export function forgetGoneBlockFolds(liveBlockIds: readonly string[]): void {
  const live = new Set(liveBlockIds);
  runInAction(() => {
    for (const fold of [...sidebarFolds]) {
      const blockId = BLOCK_STATE.exec(fold)?.[1];
      if (blockId !== undefined && !live.has(blockId)) sidebarFolds.delete(fold);
    }
  });
}

/** The fold button in a column folds the block the column is drawn in (home-column BlockHomeColumn provides it). */
export const FoldThisColumn = createContext<(() => void) | null>(null);

/** The place of the column a row is drawn in: a block's id or a window's `window:<id>` (home-column @@@window-home). */
export const ColumnPlace = createContext<string | null>(null);
