import type { EventEmitter } from 'node:events';
import { dialog, type BrowserWindow, type MessageBoxOptions, type WebContents } from 'electron';
import { sessionHostCopy } from '@main/core/host-copy';
import { log } from '@main/lib/logger';
import { leavingAgain, leavingBegun, leavingEnded } from './page-leaving';
import { isDebuggerBorrowed } from './page-debugger';
import { askRemotePerson } from './page-remote-hand';

/**
 * #72 浏览器页签里网页弹的 JS 对话框(alert / confirm / prompt)。
 *
 * Electron 自己的处理(lib/browser/api/web-contents.ts 的 `-run-dialog`)一律挂到网页所在那扇窗上:网页停在停放窗里
 * (browser-page-views.ts)时,macOS 把那扇从不显示的窗连同对话框一起排上屏幕 —— 一块没有标题栏、关不掉的白窗;
 * agent 经 CDP 答掉对话框后,Electron 那个对话框也不关,停在屏上(mac1 实测)。⇒ 接管成一条规矩:
 *
 * - **对话框只出现在人正在看的页签上**,挂在那扇咕咕窗口上;网页不在屏上时什么窗都不出。谁先答算谁的,答完就关。
 * - **不在屏上、agent 没连着**:照 Chrome 对后台页签的做法(components/javascript_dialogs/tab_modal_dialog_manager.cc)——
 *   alert 当场放行、等页签露出来再给人看;confirm 当场取消。
 * - **agent 收到了**:Chromium 先把对话框发给开着 Page 的 DevTools(Page.javascriptDialogOpening,同步、早于 Electron,
 *   mac1 实测),再交给 Electron,谁先答算谁的 ⇒ 交给 agent 经 CDP 答;网页在屏上时人也看得见、也能答。agent 先答了,
 *   人那边的随即关掉;agent 断开时还没答、网页又不在屏上 → 按上一条办。❌ 拿「调试器连着」当 agent 收到:没开 Page 时
 *   没人能答,网页一直卡着(实测)。
 * - prompt:Electron 本来就不支持(当场取消),照旧。
 * - **离开前的询问(beforeunload)**:Electron 不等人,当场答「留下」⇒ 先留下,再按上面同一套规矩问;答「离开」就把那一步
 *   再做一遍(@@@page-leaving),只放行那一次。网页里的框架自己问的:不知道它要去哪,照旧留下。
 *
 * 网页的话一律标着是谁说的(同 Chrome):标题行是发问那个框架的网站,网页自己的文字放在下面 —— ❌ 让它看起来像咕咕在问。
 *
 * Electron 没有公开的对话框钩子,`-run-dialog` / `-cancel-dialogs` 是它的内部事件(v44)。认不出时(升级后改了)
 * 不接管、记一条警告,退回 Electron 默认。
 */

type DialogType = 'alert' | 'confirm' | 'prompt';
type DialogInfo = { dialogType: DialogType; messageText: string; frame?: { origin: string } | null };
type DialogCallback = (success: boolean, userInput: string) => void;

type PageDialog = {
  type: DialogType | 'leave';
  message: string;
  /** 发问的网站(host);没有网站身份的文档(data:、预览、沙盒框架)是空的。 */
  site: string;
  /** 还没回给网页的回调;已经回过(后台的 alert 当场放行)就是 null,只剩给人看。 */
  answer: DialogCallback | null;
  /** 正在人眼前的那个对话框。 */
  showing: AbortController | null;
  /** agent 经 CDP 收到了它、会来答。 */
  agent: boolean;
  /** 另一台电脑上正在动这张网页的人在看它时,收回的办法(@@@remote-hand):这期间本机不弹。 */
  away?: () => void;
};

export type PageDialogs = {
  /** 网页露到人眼前了:有攒着的对话框就挂到那扇窗上。 */
  pageShown(): void;
  /** 网页换了窗 / 那扇窗关了:旧窗上的对话框收回来,在屏上就挂到新窗上,否则按后台的规矩办。 */
  hostChanged(): void;
  /** 网页正停着等人或 agent 答的那个对话框(alert / confirm / 离开前的询问);没有、或已经答过,就是 undefined。 */
  waiting(): string | undefined;
  answer(accept: boolean): void;
};

const wired = new WeakMap<WebContents, PageDialogs>();
export const pageDialogsOf = (webContents: WebContents): PageDialogs | undefined => wired.get(webContents);

function siteOf(origin: string | undefined): string {
  try {
    const url = new URL(origin ?? '');
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.host : '';
  } catch {
    return '';
  }
}

/** What an agent is told of a dialog. The message is the page's, so it stays quoted. */
export const dialogWords = (type: string, message: string): string => `${type} ${JSON.stringify(message)}`;

const RUN_DIALOG = '-run-dialog';
const CANCEL_DIALOGS = '-cancel-dialogs';
let warned = false;

export function wirePageDialogs(
  webContents: WebContents,
  page: { onScreen: () => boolean; host: () => BrowserWindow | null },
): PageDialogs {
  const emitter = webContents as unknown as EventEmitter;
  if (emitter.listenerCount(RUN_DIALOG) !== 1 || emitter.listenerCount(CANCEL_DIALOGS) !== 1) {
    if (!warned) log.warn('Browser page dialogs: Electron dialog internals not recognised, using Electron defaults');
    warned = true;
    return { pageShown() {}, hostChanged() {}, waiting: () => undefined, answer() {} };
  }
  emitter.removeAllListeners(RUN_DIALOG);
  emitter.removeAllListeners(CANCEL_DIALOGS);

  let pending: PageDialog | null = null;
  /** agent 经 CDP 收到了马上要来的这个对话框(Page.javascriptDialogOpening 先于 `-run-dialog` 到)。 */
  let announcedToAgent = false;
  let leaveToldToAgent = false;
  /** 下一次离开已经有人答应了。 */
  let letGo = false;

  const close = (current: PageDialog) => {
    current.showing?.abort();
    current.showing = null;
    current.away?.();
    current.away = undefined;
    if (pending === current) pending = null;
  };

  /** 回给网页(只回一次)。 */
  const reply = (current: PageDialog, success: boolean) => {
    const answer = current.answer;
    current.answer = null;
    answer?.(success, '');
  };

  /** 不在屏上、没人来答:alert 放行、留着等露出来给人看;confirm 取消。 */
  const answerInBackground = (current: PageDialog) => {
    reply(current, current.type === 'alert');
    if (current.type !== 'alert') close(current);
  };

  const show = (current: PageDialog) => {
    const host = page.host();
    if (current.showing || !host || host.isDestroyed()) return;
    const controller = new AbortController();
    current.showing = controller;
    const copy = sessionHostCopy().pageDialog;
    const options: MessageBoxOptions = {
      message: current.site ? copy.says.replace('{site}', () => current.site) : copy.pageSays,
      detail: current.message,
      signal: controller.signal,
      ...(current.type === 'leave'
        ? { message: copy.leaveTitle, detail: copy.leaveDetail, buttons: [copy.leave, copy.cancel], defaultId: 0, cancelId: 1 }
        : current.type === 'confirm'
          ? { buttons: [copy.ok, copy.cancel], defaultId: 0, cancelId: 1 }
          : { buttons: [copy.ok], defaultId: -1, cancelId: 0 }),
    };
    dialog
      .showMessageBox(host, options)
      .then(({ response }) => {
        if (controller.signal.aborted || webContents.isDestroyed()) return;
        close(current);
        reply(current, response === 0);
      })
      .catch((error: unknown) => {
        log.warn('Browser page dialogs: could not show a dialog', { error: String(error) });
        if (controller.signal.aborted) return;
        close(current);
        reply(current, false);
      });
  };

  const replacePending = (current: PageDialog) => {
    if (pending) {
      reply(pending, false);
      close(pending);
    }
    pending = current;
  };

  const askHere = (current: PageDialog) => {
    if (page.onScreen()) show(current);
    else if (!current.agent) answerInBackground(current);
  };

  const ask = (current: PageDialog) => {
    const away = askRemotePerson(webContents, { kind: current.type as 'alert' | 'confirm' | 'leave', message: current.message, site: current.site }, (choice) => {
      if (pending !== current) return;
      current.away = undefined;
      // 那一端不在了,或这台电脑的人动了手:回到本机的规矩。
      if (choice === null) return askHere(current);
      close(current);
      reply(current, choice === 'ok');
    });
    if (away) current.away = away;
    else askHere(current);
  };

  emitter.on(RUN_DIALOG, (info: DialogInfo, callback: DialogCallback) => {
    const agent = announcedToAgent;
    announcedToAgent = false;
    if (info.dialogType === 'prompt') return callback(false, '');
    // 网页在等一个对话框时不会再弹下一个;顶替的只会是攒着给人看的后台 alert。保险起见没回过的先取消。
    const current: PageDialog = { type: info.dialogType, message: info.messageText, site: siteOf(info.frame?.origin), answer: callback, showing: null, agent };
    replacePending(current);
    ask(current);
  });

  webContents.on('will-prevent-unload', (event) => {
    if (letGo) {
      letGo = false;
      event.preventDefault();
      return;
    }
    const step = leavingAgain(webContents).catch(() => undefined);
    const leave = async () => {
      const again = await step;
      if (!again || webContents.isDestroyed()) return;
      letGo = true;
      try {
        await again();
        await leavingBegun(webContents);
      } catch (error) {
        log.warn('Browser page dialogs: a page was not left', { error: String(error) });
      } finally {
        letGo = false;
      }
    };
    const current: PageDialog = { type: 'leave', message: '', site: '', answer: (yes) => { if (yes) void leave(); }, showing: null, agent: leaveToldToAgent };
    leaveToldToAgent = false;
    replacePending(current);
    void step.then((again) => {
      if (pending !== current) return;
      if (again) ask(current);
      else close(current);
    });
  });
  // 走了:答应过的那一次就用掉了(没走成的,上面 leave 收尾时清)。
  webContents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame) return;
    leavingEnded(webContents);
    if (!details.isSameDocument) letGo = false;
  });

  // 网页换页 / 关掉时 Chromium 取消它的对话框:人眼前那个关掉,攒着的不再给人看。
  emitter.on(CANCEL_DIALOGS, () => {
    if (pending) close(pending);
  });

  // 网页的对话框已经被别人(agent 经 CDP)答掉了:人那边的随即关掉。我们自己回过的(answer 为 null)不算。
  webContents.debugger.on('message', (_event, method, params: { type?: string }) => {
    // beforeunload 也会报,但它不走 `-run-dialog`:❌ 记下,否则下一个对话框会被当成 agent 收到了。
    // A borrowed debugger hears of the dialog too, and nobody behind it answers one through it.
    if (method === 'Page.javascriptDialogOpening' && !isDebuggerBorrowed(webContents.debugger)) {
      leaveToldToAgent = params?.type === 'beforeunload';
      announcedToAgent = !leaveToldToAgent;
    }
    if (method !== 'Page.javascriptDialogClosed') return;
    announcedToAgent = false;
    // 离开前的询问 Electron 当场就答了,这个「关了」不是有人答。
    if (pending?.answer && pending.type !== 'leave') {
      pending.answer = null;
      close(pending);
    }
  });
  // agent 断开时还没答:网页不在屏上就按后台的规矩办;在屏上的,人照常能答。
  webContents.debugger.on('detach', () => {
    announcedToAgent = false;
    if (!pending) return;
    pending.agent = false;
    if (pending.answer && !pending.away && !page.onScreen()) answerInBackground(pending);
  });

  const dialogs: PageDialogs = {
    pageShown() {
      if (pending && !pending.away && page.onScreen()) show(pending);
    },
    hostChanged() {
      if (!pending || pending.away) return;
      // 旧窗上那个收回来(窗被销毁时 Electron 的对话框永远不结束,不收就再也挂不上新窗)。
      pending.showing?.abort();
      pending.showing = null;
      if (page.onScreen()) show(pending);
      else if (pending.answer && !pending.agent) answerInBackground(pending);
    },
    waiting: () => pending?.answer ? dialogWords(pending.type === 'leave' ? 'beforeunload' : pending.type, pending.message) : undefined,
    answer(accept) {
      if (!pending?.answer) return;
      const current = pending;
      close(current);
      reply(current, accept);
    },
  };
  wired.set(webContents, dialogs);
  return dialogs;
}
