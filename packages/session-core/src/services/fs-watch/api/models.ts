export type WatchEventKind = 'create' | 'update' | 'delete';

export type WatchEvent = {
  kind: WatchEventKind;
  path: string;
};

export type WatchOptions = {
  /**
   * Native-level ignore globs, a property of the shared root subscription: consumers watching
   * the same root should agree on the ignore set to share one native watcher (different sets
   * create separate subscriptions). Relevance filtering beyond ignores belongs in consumers.
   */
  ignore?: string[];
  /**
   * false = 只看这一层目录的直接子项。
   *
   * 懒展开的树型 UI 只渲染「已展开目录的直接子项」,却递归监听整棵树 —— 这是范畴错误,
   * 而且不是免费的：macOS 上可用的 backend 按未忽略 entry 数逐个开 fd,监听根又是用户
   * 挑的目录(可以是家目录),大小没有上界。需要深处变化的消费者自己按层订阅。
   */
  recursive?: boolean;
  /**
   * Linux can satisfy coarse Git watches from single-directory subscriptions plus resync on nudge.
   * Explicit recursive watches always cover their named subtree.
   */
  coarse?: boolean;
  debounceMs?: number;
  /**
   * Called when the native watcher reports an event gap, after a native resubscribe, or after a
   * subprocess-backed watcher reconnects. Events may have been lost; consumers should treat all
   * derived state as stale and resync.
   */
  onResync?: () => void;
  onError?: (error: unknown) => void;
};

export type WatchHandle = {
  ready(): Promise<void>;
  release(): Promise<void>;
};

export type IWatchService = {
  watch(
    root: string,
    onEvents: (events: WatchEvent[]) => void,
    options?: WatchOptions
  ): WatchHandle;
  /** 见 WatchBackend.nudge:返回这一下有没有兑现。 */
  nudge(root?: string): Promise<boolean>;
  dispose(): Promise<void>;
};
