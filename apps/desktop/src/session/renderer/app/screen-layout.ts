import { action, computed, makeObservable, observable } from 'mobx';
import {
  equalizeAround,
  equalizeSplit,
  insertBeside,
  layoutFor,
  neighbourInOrder,
  paneLeaf,
  paneOrder,
  removePane,
  setSplitSizes,
  snapshotOf,
  type PaneEdge,
  type PaneLayoutNode,
} from '@renderer/features/tabs/pane-layout-tree';
import type { PaneLayoutSnapshotNode } from '@shared/view-state';
import { blockKey, type JoinedGroup } from '@/lib/sidebarJoinedGroups';

/** 一屏最多几块(spec session-page「一屏几块」)。 */
export const MAX_SCREEN_BLOCKS = 4;

export type ScreenSession = { projectId: string; sessionId: string };

/**
 * 一块装的东西:一个会话(连同它分好的格子和页签)、一个 App 或一个对话(人和群)。
 */
export type ScreenBlockContent =
  | ({ kind: 'session' } & ScreenSession)
  | { kind: 'app'; tabKind: string }
  | { kind: 'chat'; chatId: string }
  /** 一个对话里的一张 App 页(那个对话的那张,或为它的一个文件开的),从那个对话的页签条上拿出来单独占一块。 */
  | { kind: 'chat-app'; chatId: string; tabKind: string; itemId?: string; title: string };

/** 能单独开成一扇窗的:会话、App、一个对话(群、话题、私聊)。 */
export type WindowableContent = Extract<ScreenBlockContent, { kind: 'session' | 'app' | 'chat' }>;

/** 它能不能单独成窗:能 = 只留它这一样(拖起来的那份带着标题等多余的字段),不能 = null。 */
export function windowableContent(content: ScreenBlockContent): WindowableContent | null {
  switch (content.kind) {
    case 'session':
      return { kind: 'session', projectId: content.projectId, sessionId: content.sessionId };
    case 'app':
      return { kind: 'app', tabKind: content.tabKind };
    case 'chat':
      return { kind: 'chat', chatId: content.chatId };
    default:
      return null;
  }
}

/**
 * 一块装的是哪一样(同一样东西只在一组的一块里):会话认会话 id,App 认页签类型,对话认对话 id。
 * 左边列表按同一个键认出一行是组里的哪一块。
 */
export function contentKey(content: ScreenBlockContent): string {
  switch (content.kind) {
    case 'session':
      return blockKey.session(content.sessionId);
    case 'app':
      return blockKey.app(content.tabKind);
    case 'chat':
      return blockKey.chat(content.chatId);
    case 'chat-app':
      return blockKey.chatApp(content.chatId, content.tabKind, content.itemId);
  }
}

/** The conversation a screen's entry names (contentKey `chat:<id>`); an entry of another kind, or none, = null. */
export function chatOfEntry(entry: string | null): string | null {
  return entry?.startsWith('chat:') ? entry.slice('chat:'.length) : null;
}

/** 新的一块从旁边那块分走一半;那一半放不下(调用方量过)= 这一排一起均分(照 VS Code 的 splitSizing: auto)。 */
type InsertOptions = { even?: boolean };

/**
 * 一组的摆法:形状和份额(不带切分的 id,读回时重新编)、每块装什么、正看着哪块;`entry` = 这一屏是从左边哪一行进来的
 * (那一行的 contentKey),从那里往里点开的私聊、智能体还算这一行的屏。
 */
export type ScreenGroupSnapshot = {
  layout: PaneLayoutSnapshotNode;
  blocks: Record<string, ScreenBlockContent>;
  focused: string | null;
  entry?: string;
};

/** 存下来的:这屏那一组,加上收起来的那些组(不在屏上,点到组里任一条整组回来)。 */
export type ScreenLayoutSnapshot = Omit<ScreenGroupSnapshot, 'layout'> & {
  layout: PaneLayoutSnapshotNode | null;
  parked?: ScreenGroupSnapshot[];
};

let nextBlock = 1;
const newBlockId = () => `block-${nextBlock++}`;

/**
 * 会话页这一屏怎么摆(spec session-page「一屏几块」,#7052):一棵和会话里分格同一种的树,叶子是一块,
 * 一块 = 一个会话或一个 App,最多四块。块没有名字,会话那块认它第一枚页签。
 *
 * 拼在一屏的几块是一组(#7097,照 Arc / Zen 分屏):去看组外的一条 = 这组收起来(`parked`)、那条单独一屏;
 * 去看组里的一条 = 整组摆回来。一样东西只在一组里。
 * 每一屏还记着它是从左边哪一行进来的(`entry`):在一个群里往里点开的(资料卡「发消息」、内层侧栏的智能体)仍是那个群的屏,
 * 切走时收起来记在那个群名下,再点那个群就回到这一屏;已经在那个群的屏里再点它 = 回到群本身(`showRoot`)。
 * 只有一块、就是入口自己的屏,切走不用记。
 *
 * 只是摆法,不碰页面:每个会话页一直活在原处(@@@retained-session-pages),这里只说它此刻摆在哪一块 ——
 * 挪块、换块、关块都不重建页面。导航那一侧(看着哪条会话)由 screen-layout-actions 接上。
 */
export class ScreenLayoutStore {
  layout: PaneLayoutNode | null = null;
  readonly blocks = observable.map<string, ScreenBlockContent>({}, { deep: false });
  focusedBlockId: string | null = null;
  /** 最近看过的会话块:正看着 App 那块时,「当前会话」指的是这一块。 */
  lastSessionBlockId: string | null = null;
  /** 收起来的组(不在屏上)。 */
  readonly parked = observable.array<ScreenGroupSnapshot>([], { deep: false });
  /** 这一屏是从左边哪一行进来的(contentKey);空屏 = null。 */
  entry: string | null = null;
  /** 正在打开的这一样算在哪一行入口下(withinEntry:这屏的入口;openUnder:话题算它的群),不另起入口。 */
  private under: string | null = null;
  /**
   * 这屏被换掉之前正看着的那一样(show / showRoot 换屏时记下):开去窗里的那块是屏上唯一一块时,主窗摆回它
   * (screen-layout-actions openInWindow)。一屏单块不进 parked(它就是入口),只有这里记着它。
   */
  previous: ScreenBlockContent | null = null;

  constructor() {
    makeObservable(this, {
      layout: observable.ref,
      focusedBlockId: observable,
      lastSessionBlockId: observable,
      entry: observable,
      order: computed,
      sessions: computed,
      focusedSession: computed,
      joinedGroups: computed,
      splitKeys: computed,
      show: action,
      replaceWith: action,
      showRoot: action,
      showBeside: action,
      placeAt: action,
      close: action,
      forgetSession: action,
      forgetApp: action,
      forgetContent: action,
      focus: action,
      setSplitSizes: action,
      equalizeSplit: action,
      restore: action,
      release: action,
    });
  }

  get snapshot(): ScreenLayoutSnapshot | null {
    const parked = [...this.parked];
    // An intentionally empty screen must not promote a parked group back into the main window on restart.
    if (!this.layout) return parked.length > 0 ? { layout: null, blocks: {}, focused: null, parked } : null;
    const current = this.currentGroup()!;
    return parked.length > 0 ? { ...current, parked } : current;
  }

  /** Another account's screen takes this one's place: its own saved one, or an empty screen when it has none. */
  replaceWith(snapshot: ScreenLayoutSnapshot | null): void {
    this.clearScreen();
    this.parked.clear();
    if (snapshot) this.restore(snapshot);
  }

  /**
   * 读回存下的摆法(重启之后):这屏那一组,和收起来的那些组。认不出的块丢掉;这屏一块都不剩就当没存过;
   * 收起来的组不到两块就不再是组。
   */
  restore(snapshot: ScreenLayoutSnapshot): void {
    // 同一条会话、同一个 App 只在一组的一块里:读回来的记录里重了,留先出现的那块(这屏的先读)。
    const seen = new Set<string>();
    let current = snapshot.layout === null ? null : readGroup({ ...snapshot, layout: snapshot.layout }, seen);
    const retiredCurrent = !current && snapshot.layout !== null && hasRetiredSampleBlock(snapshot.blocks);
    if (!current && snapshot.layout !== null && !retiredCurrent) return;
    const parked = (Array.isArray(snapshot.parked) ? snapshot.parked : []).flatMap((group) => {
      const read = readGroup(group, seen);
      // A group (two blocks or more) stays a group; one block is kept only as an entry's screen saved as such.
      const entryScreen = read?.entry && group && Object.keys(group.blocks ?? {}).length === 1;
      const retiredCompanion = hasRetiredSampleBlock(group.blocks);
      return read && (read.entries.length > 1 || entryScreen || retiredCompanion) ? [read] : [];
    });
    // Restore a real parked group only when removing the retired sample changed this screen.
    if (retiredCurrent) current = parked.shift() ?? null;
    this.clearScreen();
    const restored = current ? [current, ...parked] : parked;
    for (const id of restored.flatMap((group) => group.entries.map(([blockId]) => blockId))) {
      const n = Number(/^block-(\d+)$/.exec(id)?.[1]);
      if (Number.isFinite(n) && n >= nextBlock) nextBlock = n + 1;
    }
    if (current) {
      this.blocks.replace(current.entries);
      this.layout = current.layout;
      this.focus(current.focused);
      this.entry = current.entry ?? null;
    }
    this.parked.replace(
      parked.map((group) => ({
        layout: snapshotOf(group.layout),
        blocks: Object.fromEntries(group.entries),
        focused: group.focused,
        ...(group.entry ? { entry: group.entry } : {}),
      }))
    );
  }

  /** 每一块,从左上到右下。 */
  get order(): string[] {
    return this.layout ? paneOrder(this.layout) : [];
  }

  get isFull(): boolean {
    return this.order.length >= MAX_SCREEN_BLOCKS;
  }

  /** 屏上的会话,和它们各在哪一块。 */
  get sessions(): Array<ScreenSession & { blockId: string }> {
    return this.order.flatMap((blockId) => {
      const block = this.blocks.get(blockId);
      return block?.kind === 'session' ? [{ blockId, projectId: block.projectId, sessionId: block.sessionId }] : [];
    });
  }

  /** 最近看过的那块会话(正看着的会话块;正看着 App 那块 → 之前看过的会话块;再没有 → 任一会话块)。 */
  get recentSession(): ScreenSession | undefined {
    const blockId = this.sessionSlot();
    const block = blockId ? this.blocks.get(blockId) : undefined;
    return block?.kind === 'session' ? { projectId: block.projectId, sessionId: block.sessionId } : undefined;
  }

  /** 正看着的那块是会话块时,它的会话。 */
  get focusedSession(): ScreenSession | undefined {
    const block = this.focusedBlockId ? this.blocks.get(this.focusedBlockId) : undefined;
    return block?.kind === 'session' ? { projectId: block.projectId, sessionId: block.sessionId } : undefined;
  }

  blockOfSession(sessionId: string): string | undefined {
    for (const [blockId, block] of this.blocks) if (block.kind === 'session' && block.sessionId === sessionId) return blockId;
    return undefined;
  }

  blockOfApp(tabKind: string): string | undefined {
    for (const [blockId, block] of this.blocks) if (block.kind === 'app' && block.tabKind === tabKind) return blockId;
    return undefined;
  }

  /** 这样东西此刻在这屏的哪一块(不在 = undefined)。 */
  blockOf(content: ScreenBlockContent): string | undefined {
    const key = contentKey(content);
    for (const [blockId, block] of this.blocks) if (contentKey(block) === key) return blockId;
    return undefined;
  }

  /**
   * 「这样东西此刻是并排着的几块里的一块」的唯一真值(contentKey;一块时为空):侧栏里一行的「取消并排」只认它 ——
   * 会话页自己的行直接读,壳画的行经 sidebarChatView 读同一份。群旁边贴着的那块(group-participant-panes)也算。
   */
  get splitKeys(): string[] {
    return this.order.length > 1 ? this.order.map((blockId) => contentKey(this.blocks.get(blockId)!)) : [];
  }

  /**
   * 这屏这一组和收起来的那些组,喂给左边列表(对话把自己有的那几行并在一处,lib/sidebarJoinedGroups):
   * 组员是每一块装的那样东西,不分种类 —— 哪一样在哪个列表里有一行,由那个列表自己认。
   */
  get joinedGroups(): JoinedGroup[] {
    const groups: JoinedGroup[] = [];
    if (this.order.length > 1) {
      groups.push({ members: this.order.map((blockId) => contentKey(this.blocks.get(blockId)!)), onScreen: true });
    }
    for (const group of this.parked) if (Object.keys(group.blocks).length > 1) groups.push({ members: keysOf(group), onScreen: false });
    return groups;
  }

  /**
   * 看这条会话(点左边一行、通知点开、新建完落地……,spec session-page「拼在一屏的几块是一组」):
   * 它在这屏 → 那块成为正看着的;在收起来的某一组 → 这屏收起来、那组整组摆回来,正看着它那块;
   * 哪组都不在 → 这屏收起来,它单独一屏。❌ 只换掉正看着的那一块。
   */
  show(target: ScreenSession | ScreenBlockContent): void {
    const content = asContent(target);
    const at = this.blockOf(content);
    if (at) {
      this.focus(at);
      return;
    }
    this.notePrevious();
    const key = contentKey(content);
    // 从这屏里面点开的:换掉这屏,入口不变(只有一块的那屏就是入口的一步,不另记)。
    const entry = this.currentEntry;
    const under = this.under;
    if (under && under === entry) {
      if (this.order.length > 1) this.park();
      else this.clearScreen();
      this.showAlone(content, entry);
      return;
    }
    // 已经在这一行的屏里再点它 = 回到它本身。
    if (key === entry) {
      this.showRoot(content);
      return;
    }
    // 算在别的入口下的(从通知、链接开的话题):那个入口记着的、装着它的那一屏也是它的。
    const group =
      this.parked.find((entry) => entry.entry === key) ??
      this.parked.find((entry) => (Object.keys(entry.blocks).length > 1 || (!!under && entry.entry === under)) && Object.values(entry.blocks).some((block) => contentKey(block) === key));
    this.park();
    if (group) {
      this.unpark(group);
      this.entry = group.entry ?? key;
      const blockId = this.blockOf(content);
      if (blockId) this.focus(blockId);
      return;
    }
    this.showAlone(content, under ?? key);
  }

  /**
   * 回到这一行本身(群标题、已经在它的屏里再点它那一行):它名下记着的那一屏不要了,它单独一屏。
   * 这屏是它的就丢掉(拼着几块的照旧收成一组),别的屏照常收起来。
   */
  showRoot(target: ScreenBlockContent): void {
    const key = contentKey(target);
    for (const group of this.parked.filter((entry) => entry.entry === key && Object.keys(entry.blocks).length < 2)) this.parked.remove(group);
    for (const group of this.parked.filter((entry) => entry.entry === key)) delete group.entry;
    // Already alone on its own screen: that block stays (a new block id would remount its whole conversation).
    const at = this.blockOf(target);
    if (at && this.order.length === 1 && (this.entry === key || this.entry === null)) {
      this.entry = key;
      return this.focus(at);
    }
    this.notePrevious();
    if (this.entry === key && this.order.length < 2) this.clearScreen();
    else {
      if (this.entry === key) this.entry = null;
      this.park();
    }
    this.showAlone(target, key);
  }

  private notePrevious(): void {
    const focused = this.focusedBlockId ? this.blocks.get(this.focusedBlockId) : undefined;
    if (focused) this.previous = focused;
  }

  /** 这屏的入口:记着的那一行;没记(存下来的旧摆法读回、一屏多块拆剩一块)的一块屏 = 那一块自己。 */
  get currentEntry(): string | null {
    if (this.entry) return this.entry;
    return this.order.length === 1 ? contentKey(this.blocks.get(this.order[0])!) : null;
  }

  /** 在这屏里面点开(资料卡「发消息」、内层侧栏的智能体):这一下打开的仍算这屏入口的屏。 */
  withinEntry(open: () => void): void {
    this.openUnder(this.currentEntry, open);
  }

  /** 这一下打开的算在 `entry` 那一行下:切走时这一屏记在它名下,再点它回到这里(话题的入口永远是它的群)。 */
  openUnder(entry: string | null, open: () => void): void {
    const outer = this.under;
    this.under = entry;
    try {
      open();
    } finally {
      this.under = outer;
    }
  }

  private showAlone(content: ScreenBlockContent, entry: string): void {
    const blockId = newBlockId();
    this.blocks.set(blockId, content);
    this.layout = paneLeaf(blockId);
    this.entry = entry;
    this.focus(blockId);
  }

  /**
   * ⌘ 点左边一行:拼进这屏,放在正看着那块的右边。已经在屏上 = 去那块;满了 = 不放(返回 false);
   * 它在收起来的别的组里 = 从那组挪过来(一条只在一组里)。
   */
  showBeside(target: ScreenSession | ScreenBlockContent, options: InsertOptions = {}): boolean {
    const content = asContent(target);
    if (!this.layout || this.blockOf(content)) {
      this.show(content);
      return true;
    }
    if (this.isFull) return false;
    this.release(content);
    this.insert(content, this.focusedBlockId ?? this.order[0], 'right', options);
    return true;
  }

  /** 拖到 `targetId` 那块的边上能不能接:不是它自己那块,而且屏上还有地方(它本来就在屏上 = 挪,总有地方)。 */
  canPlaceAt(content: ScreenBlockContent, targetId: string): boolean {
    if (!this.blocks.has(targetId)) return false;
    const from = this.blockOf(content);
    if (from === targetId) return false;
    return from !== undefined || !this.isFull;
  }

  /**
   * 贴着 `targetId` 那块的一条边分出一块放它;它本来在别的块 = 那块挪过来(带着它分好的格子);
   * 它在收起来的别的组里 = 从那组挪过来。
   */
  placeAt(content: ScreenBlockContent, targetId: string, edge: PaneEdge, options: InsertOptions = {}): boolean {
    if (!this.layout || !this.canPlaceAt(content, targetId)) return false;
    const from = this.blockOf(content);
    if (from) {
      this.layout = removePane(this.layout, from);
      this.blocks.delete(from);
      if (this.lastSessionBlockId === from) this.lastSessionBlockId = null;
    } else {
      this.release(content);
    }
    this.insert(content, targetId, edge, options);
    return true;
  }

  /**
   * 从这一组拿出一块(块右上 ×、左边那行右键「从这一组拿出来」;它回到左边列表原位)。只剩一块时不拿:屏上总有一块。
   * 正看着的被拿走,看它旁边那块。拿完只剩一块 = 这组散了。
   */
  close(blockId: string): boolean {
    if (!this.layout || this.order.length <= 1 || !this.blocks.has(blockId)) return false;
    const next = neighbourInOrder(this.layout, blockId, 'after') ?? neighbourInOrder(this.layout, blockId, 'before');
    this.layout = removePane(this.layout, blockId);
    // Closing a group's message block leaves its shared conversation list with the remaining messages.
    if (contentKey(this.blocks.get(blockId)!) === this.entry && !/^(chat|project):/.test(this.entry ?? '')) this.entry = null;
    this.blocks.delete(blockId);
    if (this.lastSessionBlockId === blockId) this.lastSessionBlockId = this.sessions[0]?.blockId ?? null;
    if (this.focusedBlockId === blockId) {
      const lastSession = this.lastSessionBlockId;
      this.focus(next && this.blocks.get(next)?.kind === 'session' ? next : (lastSession ?? next ?? this.order[0]));
    }
    return true;
  }

  /** 这条会话没了(归档、删除):它那块收掉(收起来的组里也一样);它是屏上唯一一块就整屏清空,下一次看谁就从谁开始。 */
  forgetSession(sessionId: string): void {
    this.forgetContent({ kind: 'session', projectId: '', sessionId });
  }

  /** 这个 App 不在一块里了(放进了某条会话、退出、停用)。 */
  forgetApp(tabKind: string): void {
    this.forgetContent({ kind: 'app', tabKind });
  }

  /** 这样东西没了(会话归档删除、App 停用、项目删除):它那块收掉(收起来的组里也一样);是屏上唯一一块就整屏清空。 */
  forgetContent(content: ScreenBlockContent): void {
    if (this.previous && sameContent(this.previous, content)) this.previous = null;
    const at = this.blockOf(content);
    if (at) this.forget(at);
    // 收起来的每一组里都拿掉它:一样东西可以同时在这屏和某个收起来的组里(从别的群加进来的智能体),❌ 只收一处。
    while (this.parkedContents.some((block) => sameContent(block, content))) this.release(content);
  }

  /** 收起来的组里的每一块(读回来之后核对它们还在不在;点左栏 App 图标时它在不在某一组里)。 */
  get parkedContents(): ScreenBlockContent[] {
    return this.parked.flatMap((group) => Object.values(group.blocks));
  }

  /** 它要去别处(拼进这屏、开成窗、没了):从收起来的那组里拿出来。那组只剩一块 = 散了,不再记着。 */
  release(content: ScreenBlockContent): void {
    const index = this.parked.findIndex((group) => Object.values(group.blocks).some((block) => sameContent(block, content)));
    if (index < 0) return;
    const group = this.parked[index];
    const [blockId] = Object.entries(group.blocks).find(([, block]) => sameContent(block, content))!;
    const rest = Object.entries(group.blocks).filter(([id]) => id !== blockId);
    if (rest.length < 2) {
      this.parked.splice(index, 1);
      return;
    }
    const layout = removePane(layoutFor(Object.keys(group.blocks), group.layout), blockId);
    // 留下的几块仍在它们的入口下(群):点那个群还摆回它们。入口就是拿走的这一块时,入口跟它一起走(同 close)。
    const entry = group.entry && group.entry !== contentKey(content) ? group.entry : undefined;
    this.parked.splice(index, 1, {
      layout: snapshotOf(layout),
      blocks: Object.fromEntries(rest),
      focused: group.focused === blockId ? paneOrder(layout)[0] : group.focused,
      ...(entry ? { entry } : {}),
    });
  }

  focus(blockId: string): void {
    if (!this.blocks.has(blockId)) return;
    this.focusedBlockId = blockId;
    if (this.blocks.get(blockId)?.kind === 'session') this.lastSessionBlockId = blockId;
  }

  setSplitSizes(splitId: string, sizes: readonly number[]): void {
    if (this.layout) this.layout = setSplitSizes(this.layout, splitId, sizes);
  }

  equalizeSplit(splitId: string): void {
    if (this.layout) this.layout = equalizeSplit(this.layout, splitId);
  }

  private forget(blockId: string): void {
    if (this.order.length > 1) {
      this.close(blockId);
      return;
    }
    this.clearScreen();
  }

  private clearScreen(): void {
    this.layout = null;
    this.blocks.clear();
    this.focusedBlockId = null;
    this.lastSessionBlockId = null;
    this.entry = null;
  }

  private currentGroup(): ScreenGroupSnapshot | null {
    if (!this.layout) return null;
    return {
      layout: snapshotOf(this.layout),
      blocks: Object.fromEntries(this.blocks),
      focused: this.focusedBlockId,
      ...(this.entry ? { entry: this.entry } : {}),
    };
  }

  /**
   * 这屏收起来(要去看别的组 / 别的会话):两块以上就是一组、记着,装的是什么都一样 —— 点组里任一样(左边的会话行、
   * 对话行、项目行,左栏的 App 图标)整组摆回来。只有一块:是从入口往里点开的那一步就记在入口名下(再点入口回到它),
   * 就是入口自己 = 不用记。一个入口只记最后那一屏。
   */
  private park(): void {
    const current = this.currentGroup();
    const single = this.order.length === 1 ? contentKey(this.blocks.get(this.order[0])!) : null;
    if (current && (this.order.length > 1 || (this.entry && single !== this.entry))) {
      if (this.entry) for (const group of this.parked.filter((entry) => entry.entry === this.entry)) this.parked.remove(group);
      this.parked.push(current);
    }
    this.clearScreen();
  }

  /** 收起来的那组整组摆回这屏。 */
  private unpark(group: ScreenGroupSnapshot): void {
    this.parked.remove(group);
    const entries = Object.entries(group.blocks);
    this.blocks.replace(entries);
    this.layout = layoutFor(
      entries.map(([id]) => id),
      group.layout
    );
    this.focus(group.focused && this.blocks.has(group.focused) ? group.focused : this.order[0]);
  }

  /** 「当前会话」那块:正看着的会话块;正看着 App 那块 → 最近看过的会话块;再没有 → 任一会话块。 */
  private sessionSlot(): string | undefined {
    const focused = this.focusedBlockId ? this.blocks.get(this.focusedBlockId) : undefined;
    if (focused?.kind === 'session') return this.focusedBlockId!;
    if (this.lastSessionBlockId && this.blocks.get(this.lastSessionBlockId)?.kind === 'session') return this.lastSessionBlockId;
    return this.sessions[0]?.blockId;
  }

  private insert(content: ScreenBlockContent, targetId: string, edge: PaneEdge, { even = false }: InsertOptions = {}): void {
    const blockId = newBlockId();
    this.blocks.set(blockId, content);
    this.layout = this.layout ? insertBeside(this.layout, targetId, blockId, edge) : paneLeaf(blockId);
    if (even) this.layout = equalizeAround(this.layout, blockId);
    this.focus(blockId);
  }
}

/**
 * 读回一组:认不出的块、别的组已经有了的会话 / App 丢掉(`seen` 跨组共用);一块不剩、超过四块、形状坏了 = 读不出。
 */
function hasRetiredSampleBlock(blocks: ScreenGroupSnapshot['blocks']): boolean {
  return Object.values(blocks ?? {}).some((block: { kind?: string }) => block?.kind === 'sample-project');
}

function readGroup(
  snapshot: ScreenGroupSnapshot,
  seen: Set<string>
): { entries: Array<[string, ScreenBlockContent]>; layout: PaneLayoutNode; focused: string; entry?: string } | null {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const mine = new Set<string>();
  const entries = Object.entries(snapshot.blocks ?? {}).filter((entry): entry is [string, ScreenBlockContent] => {
    const block = entry[1];
    if (!isBlockContent(block)) return false;
    const key = contentKey(block);
    if (seen.has(key) || mine.has(key) || seen.has(`block:${entry[0]}`) || mine.has(`block:${entry[0]}`)) return false;
    mine.add(key);
    mine.add(`block:${entry[0]}`);
    return true;
  });
  if (entries.length === 0 || entries.length > MAX_SCREEN_BLOCKS) return null;
  let layout: PaneLayoutNode;
  try {
    // 形状先排好再动这屏:记录里的形状坏了会在这一步抛,❌ 留下「块记着、形状没有」的半截(读不出就当没存过)。
    layout = layoutFor(
      entries.map(([id]) => id),
      snapshot.layout
    );
  } catch {
    return null;
  }
  for (const key of mine) seen.add(key);
  const ids = entries.map(([id]) => id);
  const focused = snapshot.focused && ids.includes(snapshot.focused) ? snapshot.focused : paneOrder(layout)[0];
  return { entries, layout, focused, ...(typeof snapshot.entry === 'string' && snapshot.entry !== 'sample-project' ? { entry: snapshot.entry } : {}) };
}

/** 一组里的每一块装的东西(contentKey),从左上到右下。 */
function keysOf(group: ScreenGroupSnapshot): string[] {
  return paneOrder(layoutFor(Object.keys(group.blocks), group.layout)).flatMap((blockId) => {
    const block = group.blocks[blockId];
    return block ? [contentKey(block)] : [];
  });
}


function sameContent(a: ScreenBlockContent, b: ScreenBlockContent): boolean {
  return contentKey(a) === contentKey(b);
}

/** 只给了会话的那种老调用(看这条会话)= 一块会话。 */
function asContent(target: ScreenSession | ScreenBlockContent): ScreenBlockContent {
  return 'kind' in target ? target : { kind: 'session', projectId: target.projectId, sessionId: target.sessionId };
}

function isBlockContent(value: unknown): value is ScreenBlockContent {
  const block = value as Partial<{ kind: string; projectId: string; sessionId: string; tabKind: string; chatId: string; title: string }> | null;
  if (!block || typeof block !== 'object') return false;
  switch (block.kind) {
    case 'session':
      return typeof block.projectId === 'string' && typeof block.sessionId === 'string';
    case 'app':
      return typeof block.tabKind === 'string';
    case 'chat':
      return typeof block.chatId === 'string';
    case 'chat-app':
      return typeof block.chatId === 'string' && typeof block.tabKind === 'string' && typeof block.title === 'string';
    default:
      return false;
  }
}

export const screenLayout = new ScreenLayoutStore();
