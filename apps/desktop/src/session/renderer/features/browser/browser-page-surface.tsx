import { useEffect, useLayoutEffect, useRef } from 'react';
import { rendererLogger } from '@/lib/log';
import { events, rpc } from '@renderer/lib/ipc';
import { browserPageEventChannel } from '@shared/events/browserEvents';
import { forgetPageFocus, guardHostFocus, notePageFocus } from './browser-host-focus';
import { BrowserPageHandle } from './browser-page-handle';
import { PagePlaceholder } from './page-placeholder';

const surfaceLog = rendererLogger('browser/page-surface');

/**
 * #7274 页签里网页那一块:界面里只是一块占位(page-placeholder.ts),网页本身是主进程持有的 WebContentsView,摆在这一块的位置上
 * (browser-page-views.ts)。这里负责页签自己的事:
 * - 挂上 / 卸下时请主进程建 / 收那张网页(页签挪位置时主进程接着用原来那张,❌ 重新载入);
 * - 主进程报来的网页事件交给 handle(地址栏、前进后退据此更新),网页歇下来时重取它的截图。
 */
export function BrowserPageSurface({
  browserId,
  partition,
  initialUrl,
  visible,
  covered = false,
  onHandle,
}: {
  browserId: string;
  partition: string;
  /** 只在第一次建这张网页时用;之后换地址走 handle.loadURL。 */
  initialUrl: string;
  /** 页签此刻在屏上(激活的页签、会话页在屏上)。 */
  visible: boolean;
  /** 页签自己的起始页 / 加载失败页正盖着网页:不用采样就知道被盖着(侧栏滑进来的头一帧,采样还点不到它)。 */
  covered?: boolean;
  onHandle: (handle: BrowserPageHandle | null) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const placeholderRef = useRef<PagePlaceholder | null>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  const onHandleRef = useRef(onHandle);
  onHandleRef.current = onHandle;
  const initialUrlRef = useRef(initialUrl);

  // Before the other two: they work on this one.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const windowName = element.ownerDocument.defaultView?.name ?? '';
    const placeholder = new PagePlaceholder(element, {
      browserId,
      visible: visibleRef.current,
      covered: () => coveredRef.current,
      report: (mode, rect) => rpc.browser.layoutPage({
        browserId,
        windowName,
        mode,
        rect: rect ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height } : null,
      }),
      snapshot: () => rpc.browser.snapshotPage(browserId),
    });
    placeholderRef.current = placeholder;
    return () => placeholder.dispose();
  }, [browserId, partition]);

  useEffect(() => {
    const element = ref.current;
    const win = element?.ownerDocument.defaultView;
    const placeholder = placeholderRef.current;
    if (!element || !win || !placeholder) return;
    guardHostFocus(win);
    const windowName = win.name;
    const handle = new BrowserPageHandle(browserId, element);
    let disposed = false;

    const stopEvents = events.on(browserPageEventChannel, (event) => {
      if (event.browserId !== browserId) return;
      if (event.type === 'focus' || event.type === 'blur') notePageFocus(browserId, windowName, event.type === 'focus');
      handle.apply(event);
    });
    const PICTURE_ON = ['did-stop-loading', 'input-idle', 'blur'] as const;
    for (const type of PICTURE_ON) handle.addEventListener(type, placeholder.takePicture);

    void rpc.browser
      .mountPage({ browserId, partition, url: initialUrlRef.current, windowName })
      .then((result) => {
        if (disposed) return;
        if (!result.success) {
          surfaceLog.error({ browserId, error: result.error }, 'the browser page could not be created');
          return;
        }
        handle.mounted(result);
        onHandleRef.current(handle);
        placeholder.start();
      });

    return () => {
      disposed = true;
      stopEvents();
      for (const type of PICTURE_ON) handle.removeEventListener(type, placeholder.takePicture);
      forgetPageFocus(browserId);
      onHandleRef.current(null);
      void rpc.browser.releasePage(browserId);
    };
  }, [browserId, partition]);

  useLayoutEffect(() => placeholderRef.current?.setVisible(visible), [visible, browserId, partition]);

  return (
    <div
      ref={ref}
      data-browser-page={browserId}
      // 点页签后焦点交给网页(pane-content 的内容聚焦器认这个标记):占位接住 focus、转给网页。
      tabIndex={-1}
      onFocus={() => void rpc.browser.pageCommand({ browserId, command: 'focus' })}
      className="h-full w-full bg-background bg-[length:100%_100%] bg-no-repeat outline-none"
    />
  );
}
