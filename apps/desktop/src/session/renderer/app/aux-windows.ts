import { action, makeObservable, observable } from 'mobx';
import type { PaneLayoutStore } from '@renderer/features/tabs/pane-layout-store';
import { auxLayerOf } from './aux-layers';
import { contentKey, type ScreenBlockContent, type WindowableContent } from './screen-layout';

/** 一条会话的页签存储里管单独成窗那几格的部分(PaneLayoutStore)。 */
export interface TabWindowHome {
  readonly windowPanes: ReadonlyMap<string, unknown>;
  returnFromWindow(windowPaneId: string): void;
}

/** 单独成窗的一枚页签:哪条会话的、装在那条会话页签存储(`home`)里哪一格。 */
export type AuxTabContent = { kind: 'tab'; projectId: string; sessionId: string; paneId: string; home: TabWindowHome };

/** 单独成窗的一个对话里的一枚页签(群文件夹、App、文件、话题):装在那个对话页签存储(`home`)里哪一格。 */
export type AuxChatTabContent = { kind: 'chat-tab'; chatId: string; paneId: string; home: PaneLayoutStore };

/**
 * 单独成窗的看图(像微信那样点开图片就是一扇小窗):窗里只有查看器本身。查看器归壳(ImagePreviewProvider),
 * 它经桥要一扇窗、把自己画进去;`onClosed`:人关了这扇窗,查看器跟着收。全 app 只有一扇,再点一张图就在这扇里换。
 */
export type AuxImageContent = { kind: 'image'; title: string; onClosed: () => void };

/** 一扇窗装的:一整块(一个会话 / 一个 App / 一个对话)、一枚页签,或一个看图的查看器。 */
export type AuxWindowContent = WindowableContent | AuxTabContent | AuxChatTabContent | AuxImageContent;

/** 一扇窗的大小与位置(屏幕坐标);没给 = 默认大小,系统摆位置。 */
export type AuxWindowBounds = { width: number; height: number; left?: number; top?: number };

/** 装的是屏上的一块(会话、App、对话)= 它在窗里就不在屏上;页签、看图不是。 */
export function isBlockWindow(content: AuxWindowContent): content is WindowableContent {
  return content.kind === 'session' || content.kind === 'app' || content.kind === 'chat';
}

export type AuxWindow = {
  id: string;
  content: AuxWindowContent;
  /** 浏览器给的那扇窗;打开成功之前是 null。 */
  handle: Window | null;
  /** 拖到窗口外松手的那一点(屏幕坐标):窗开在那里。 */
  at?: { screenX: number; screenY: number };
  /** 这扇窗要的大小与位置(看图按图的比例);没给 = 默认。 */
  bounds?: AuxWindowBounds;
  /** 窗里的东西画好了(各页自己报,markDrawn):窗是藏着建的,画好了才露出来。 */
  drawn: boolean;
};

let nextWindow = 1;

/**
 * @@@window-home — a conversation in a window of its own has its home's column too, left of it in that window. Its place is
 * `window:<id>` where a block's is its block id (home-column BlockHomeColumn): folds, the away lane and the column's width
 * work the same; what is opened from that column opens in that window (screen-layout-actions @@@open-in-place).
 */
export const windowPlace = (windowId: string): string => `window:${windowId}`;
export const placeWindowId = (place: string | undefined): string | null => place?.startsWith('window:') ? place.slice('window:'.length) : null;

/**
 * 单独成窗的那几样(spec session-page「一屏几块」:一枚页签、一整块、一个 App 都能单独成窗;窗口怎么叠交给系统)。
 *
 * 一样东西只在一处:在窗里 = 不在这屏的任何一块里,也不在别的窗里。窗里那块的界面由 AuxWindowHost 画进那扇窗,
 * 用的是同一份数据;这里只记有哪几扇、各装着什么、此刻焦点在哪扇(快捷键只给焦点所在的那一处)。
 */
class AuxWindowStore {
  readonly windows = observable.map<string, AuxWindow>({}, { deep: false });
  /**
   * 已经收掉、窗还在屏上的那几扇(@@@aux-window-closing):不再算「在窗里」,但它的界面留着,等主进程把窗藏起来
   * (aux-window-host)才拆 —— ❌ 先拆后关露出一扇白窗。
   */
  readonly closing = observable.map<string, AuxWindow>({}, { deep: false });
  /** 系统焦点此刻在哪扇子窗;在主窗 = null。 */
  focusedWindowId: string | null = null;

  constructor() {
    makeObservable(this, {
      focusedWindowId: observable,
      add: action,
      remove: action,
      closed: action,
      setHandle: action,
      setFocused: action,
      markDrawn: action,
      update: action,
    });
  }

  add(content: AuxWindowContent, at?: AuxWindow['at'], bounds?: AuxWindowBounds): string {
    const id = `w${nextWindow++}`;
    this.windows.set(id, { id, content, handle: null, drawn: false, ...(at ? { at } : {}), ...(bounds ? { bounds } : {}) });
    return id;
  }

  /** 窗里的东西画好了:藏着的窗可以露出来了(aux-window-host)。 */
  markDrawn(id: string): void {
    const window = this.windows.get(id);
    if (window && !window.drawn) this.windows.set(id, { ...window, drawn: true });
  }

  /** 同一扇窗换装的东西(看图在已开的那扇里换一张):内容与大小换掉,窗不重开。 */
  update(id: string, content: AuxWindowContent, bounds?: AuxWindowBounds): void {
    const window = this.windows.get(id);
    if (window) this.windows.set(id, { ...window, content, ...(bounds ? { bounds } : {}) });
  }

  /** 看图那扇窗(全 app 只有一扇)。 */
  imageWindow(): AuxWindow | undefined {
    for (const window of this.windows.values()) if (window.content.kind === 'image') return window;
    return undefined;
  }

  remove(id: string): AuxWindow | undefined {
    const window = this.windows.get(id);
    this.windows.delete(id);
    if (window?.handle && !window.handle.closed) this.closing.set(id, window);
    if (this.focusedWindowId === id) this.focusedWindowId = null;
    return window;
  }

  /** 收掉的那扇已经不在屏上了:它的界面可以拆了。 */
  closed(id: string): void {
    this.closing.delete(id);
  }

  setHandle(id: string, handle: Window): void {
    const window = this.windows.get(id);
    if (window) this.windows.set(id, { ...window, handle });
  }

  /** The document an element is drawn in, when that is one of these windows: its layer. The main window = null. */
  layerOf(doc: Document): HTMLElement | null {
    return auxLayerOf(doc);
  }

  /** Every document drawn now: the main window's, then each open window's. */
  documents(): Document[] {
    return [document, ...[...this.windows.values()].flatMap((w) => (w.handle && !w.handle.closed ? [w.handle.document] : []))];
  }

  setFocused(id: string | null): void {
    this.focusedWindowId = id;
  }

  windowOfSession(sessionId: string): AuxWindow | undefined {
    for (const window of this.windows.values()) {
      if (window.content.kind === 'session' && window.content.sessionId === sessionId) return window;
    }
    return undefined;
  }

  /** 装着这条会话里某几枚页签的那几扇窗。 */
  tabWindowsOfSession(sessionId: string): AuxWindow[] {
    return [...this.windows.values()].filter((window) => window.content.kind === 'tab' && window.content.sessionId === sessionId);
  }

  windowOfApp(tabKind: string): AuxWindow | undefined {
    for (const window of this.windows.values()) {
      if (window.content.kind === 'app' && window.content.tabKind === tabKind) return window;
    }
    return undefined;
  }

  /** 装着这条会话里某一枚页签的那扇窗(那一格的 id)。 */
  windowOfTabPane(paneId: string): AuxWindow | undefined {
    for (const window of this.windows.values()) {
      if ((window.content.kind === 'tab' || window.content.kind === 'chat-tab') && window.content.paneId === paneId) return window;
    }
    return undefined;
  }

  windowOf(content: ScreenBlockContent): AuxWindow | undefined {
    const key = contentKey(content);
    for (const window of this.windows.values()) {
      if (isBlockWindow(window.content) && contentKey(window.content) === key) return window;
    }
    return undefined;
  }
}

export const auxWindows = new AuxWindowStore();
