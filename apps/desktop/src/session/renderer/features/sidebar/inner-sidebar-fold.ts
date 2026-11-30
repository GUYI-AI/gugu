import { setSidebarFold, sidebarFolds } from './sidebar-folds';

// #2548 ⑤ 内层栏可以收起(刘威提议稿 v1)。收钮在这一列头一行(笔的右边);收起后这一列让开,这一块正文左上角浮出「展开内层栏」,
// 这一块最左那条页签条给它让出车道(TabStripShell reserveShellRestoreLane,home-column homeColumnAway)。
// 收起是一个全局的开关:换到别的群、项目、示例也收着,直到再展开(提议稿「全局记住」)。重启、更新后照样收着(owner 11-14),
// 同左边那个列表:都记在侧栏那份快照里(sidebar-folds)。展开钮上 ❌ 挂数:话题里叫到你的,记在左边群那一行的红数上。
// 一块窄到放不下这一列时只那一块收着,❌ 改这个开关(home-column BlockHomeColumn)。

/** 用户收起了内层栏。 */
export const innerSidebarFolded = {
  get: (): boolean => sidebarFolds.has('inner'),
};

export function setInnerSidebarFolded(folded: boolean): void {
  setSidebarFold('inner', folded);
}
