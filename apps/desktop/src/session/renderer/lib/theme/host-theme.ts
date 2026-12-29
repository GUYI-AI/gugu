/**
 * @@@task-fusion (#2802) — 主题的唯一真值:咕咕写在 `<html data-theme>` 上的那个。
 *
 * 从前会话页自己存一份(它的 app-settings `theme` + localStorage `emdash-theme`),
 * 于是同一个 `<html>` 上挂着两套互不相干的标记:`data-theme="light"`(咕咕)和
 * `class="emdark"`(会话页)。CSS 层面碰巧不出事——`EmdashSessionFrame` 会把跟随咕咕的
 * emlight/emdark 打在**挂载元素**上,离得近所以赢了根上那个错的。但读 JS 的那批消费者
 * (plugin-icon 选明暗图标变体、代码编辑器、sonner、代码高亮)拿的是会话页那份,全都拿到 emdark。
 * owner 实遇的症状:亮色主题下 Grok 的图标是**白的**,画在白底上,那一行看起来就是个洞
 * (实测 fill=#fff、data-theme=light)。
 *
 * 所以读写都收敛到这里一处。属性 = 真值,咕咕的 provider 观察它并同步自身 state,
 * 会话页的 provider 用 useSyncExternalStore 订阅它 —— 没有第二处可以漂。
 *
 * **偏好**(用户在设置里选的)与**真值**(当下到底是浅还是深)是两层。
 * 偏好存在这台设备的偏好里(lib/devicePreferences.ts:桌面 = 窗口自己的文件,主进程据它落 mac 原生外观和终端配色;
 * web / 手机 = localStorage `app-theme`),取值 `light` / `dark` / `system`;旧 `plain-white` 按浅色读取。真值永远是解析后的
 * `light` / `dark`,落在 `<html data-theme>` 上。选了 `system` 时真值随系统外观走,
 * 由 `startHostThemeSystemSync()` 一处负责改写属性 —— 两个 React 根都只是观察者。
 */
import { appThemeColors } from './app-theme-colors';
import { readDevicePreferences, subscribeDevicePreferences, writeDevicePreferences } from '@/lib/devicePreferences';

export type EffectiveTheme = 'emlight' | 'emdark';

/** 真值:当下到底是浅还是深。落在 `<html data-theme>` 上。 */
export type HostTheme = 'light' | 'dark';

/** 偏好:用户在设置里选的那一项。`system` = 跟随系统外观。 */
export type ThemePreference = HostTheme | 'system';

function prefersDarkQuery(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  return window.matchMedia('(prefers-color-scheme: dark)');
}

/** 系统外观当下是不是深色。拿不到 matchMedia(测试/SSR)时按浅色。 */
function systemPrefersDark(): boolean {
  return prefersDarkQuery()?.matches === true;
}

/** 把偏好解析成明暗真值:`system` 查系统外观。 */
function resolveThemePreference(preference: ThemePreference): HostTheme {
  if (preference === 'system') return systemPrefersDark() ? 'dark' : 'light';
  return preference;
}

/** 读用户选的那一项(@@@1424 出厂浅色;存的值不认识时按出厂值,❌ 不猜)。 */
export function readThemePreference(): ThemePreference {
  return readDevicePreferences().theme;
}

/**
 * 偏好的变化不一定伴随真值的变化 —— 系统是浅色时,从「浅色」切到「跟随系统」解析出来还是
 * `light`。只读明暗真值的消费者看不出区别,设置界面的选中态要读偏好本身。
 * ⇒ 偏好自带一条通知链,与属性那条并列。
 */
export const subscribeToThemePreference = subscribeDevicePreferences;

function applyEffectiveTheme(theme: HostTheme, preference: ThemePreference): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.themePreference = preference;
  notifyHostTheme();
}

/**
 * @@@window-tone — 无边框窗口(Windows/Linux)在网页内容画出来之前露出来的那块底色。
 * 主题真值只有这里一个写入者,所以也只有这里知道该告诉主进程什么;主进程只被告知
 * (见 electron/main.ts 同名注释)。web 构建没有这座桥,静默跳过即可 —— 那里根本没有无边框窗口。
 */
export function notifyHostTheme(): void {
  if (typeof window === 'undefined') return;
  window.electronAPI?.syncWindowTone?.(readEffectiveHostTheme(), appThemeColors(),
    getComputedStyle(document.documentElement).getPropertyValue('--ground-base').trim());
}

/** 读真值。属性缺失时按浅色 —— 与 index.html 里那段引导脚本的默认一致。 */
export function readEffectiveHostTheme(): HostTheme {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

/** 把咕咕的 `light`/`dark` 翻成会话页自身 CSS 用的 `emlight`/`emdark`。 */
export function readHostTheme(): EffectiveTheme {
  return readEffectiveHostTheme() === 'dark' ? 'emdark' : 'emlight';
}

export function subscribeToHostTheme(onChange: () => void): () => void {
  if (typeof document === 'undefined') return () => {};
  // Use the document's own DOM realm (also valid when embedded/test roots do not export browser globals).
  const observer = new document.defaultView!.MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-theme-preference'],
  });
  return () => observer.disconnect();
}

/**
 * 写偏好,并把解析出来的真值落到属性上。返回落下去的那个真值。
 * @@@native-appearance (#7333) mac 的 themeSource 由主进程按存下的偏好自己落;从手选切回「跟随系统」的这一刻,
 * matchMedia 还停在手选的明暗上,等主进程落完 themeSource,系统外观的变化经 startHostThemeSystemSync 落到属性上。
 */
export function writeThemePreference(preference: ThemePreference): HostTheme {
  writeDevicePreferences({ theme: preference });
  // Storage can refuse a write. Apply the preference the store accepted, not the one requested.
  return hydrateHostTheme();
}

/** 手动选定一个具体的明暗态(= 偏好落成 light/dark,不再跟随系统)。 */
export function writeHostTheme(next: EffectiveTheme): void {
  writeThemePreference(next === 'emdark' ? 'dark' : 'light');
}

/**
 * 「跟随系统」的唯一执行处:系统外观一变,就把新真值写回属性,其余人照旧只观察属性。
 *
 * 两个 React 根都会调它,所以按引用计数做成幂等 —— 监听器只挂一份,最后一个撤了才摘。
 * ❌ 别在别处再挂一个 `prefers-color-scheme` 监听:那就又有第二处能改真值了。
 */
let systemSyncRefCount = 0;
let detachSystemSync: (() => void) | null = null;

export function startHostThemeSystemSync(): () => void {
  const mq = prefersDarkQuery();
  if (!mq) return () => {};

  systemSyncRefCount += 1;
  if (!detachSystemSync) {
    const handler = () => {
      if (readThemePreference() !== 'system') return;
      applyEffectiveTheme(systemPrefersDark() ? 'dark' : 'light', 'system');
    };
    mq.addEventListener('change', handler);
    detachSystemSync = () => mq.removeEventListener('change', handler);
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    systemSyncRefCount -= 1;
    if (systemSyncRefCount === 0 && detachSystemSync) {
      detachSystemSync();
      detachSystemSync = null;
    }
  };
}

/**
 * 把存下来的偏好解析成真值落到属性上。
 * 属性缺失时❌不能默认浅色 —— 存的可能是「跟随系统」而系统正是深色。
 */
export function hydrateHostTheme(): HostTheme {
  const preference = readThemePreference();
  const resolved = resolveThemePreference(preference);
  applyEffectiveTheme(resolved, preference);
  return resolved;
}

/**
 * 翻转真值,并把偏好落成翻到的那一个 —— 翻转是一次**手动选定**,选完就不再跟随系统。
 * (从「跟随系统」翻,翻的是当下解析出来的那个真值的反面。)
 */
export function nextHostTheme(current: EffectiveTheme): EffectiveTheme {
  return current === 'emlight' ? 'emdark' : 'emlight';
}

/** 翻转主题,返回实际生效的主题。 */
export function toggleHostTheme(): EffectiveTheme {
  writeHostTheme(nextHostTheme(readHostTheme()));
  return readHostTheme();
}
