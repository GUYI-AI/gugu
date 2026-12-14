import { folderPictureSize } from '@/components/markdown/pictureBox';
import { createChatContext, DEFAULT_CONFIG } from '@gugu/session-chat-ui/headless';
import type { ChatConfig, ChatContext } from '@gugu/session-chat-ui';
import { subscribeLocale } from '@/i18n';
import { installedApps, LOCAL_HOST, peekInstalledApps } from '@renderer/features/apps/installed-apps';
import { readSelfIdentityBridge } from '@/lib/selfIdentityBridge';
import { integrationsCatalog } from '@/components/connections/connection-replicas';
import { LOCAL_HOST_KEY } from '@renderer/features/library/library-host';
import { senderAvatarUrl, subscribeSenderAvatars } from './sender-avatar';
import { SESSION_CHAT_FONT_STACK } from './font-stack';
import { chatMentionProvider, registerIssueMentionIcons } from './chat-mention-provider';
import { getSessionLocaleSnapshot, subscribeSessionLocale, translateSessionMessage } from '../../localization/locale-store';
import { readChatSummary, resolveChatId, subscribeChatNames } from '@/lib/chatSummariesBridge';
import { chatDisplayName } from './chat-name';
import { chatActor } from './actor-identity';
import { billingLinksAvailable } from '@/lib/appLinks';
import { scaledTextPx } from '@/mobile/textScale';

// 手机消息正文 15/20,与气泡的 --font-prose-phone(tokens.css)同一档。
const PHONE_CHAT_BODY_PX = 15;

let shared: ChatContext | null = null;
let didPreloadIssueMentionIcons = false;

// Review-only switch comes from the generated entry, before any module executes.
const U19_FONT = 'Gugu Hans';
const u19FontEnabled = () => typeof document !== 'undefined'
  && document.documentElement.hasAttribute('data-u19-font-review');

function invalidateWhenU19FontLoads(context: ChatContext): ChatContext {
  if (!u19FontEnabled() || !document.fonts) return context;
  const fontSet = document.fonts;
  const update = (event: FontFaceSetLoadEvent) => {
    if (!event.fontfaces.some(face => face.family.replace(/['"]/g, '') === U19_FONT)) return;
    context.sharedCaches.clearTextMeasure();
    context.bumpEpoch();
  };
  fontSet.addEventListener('loadingdone', update);
  const dispose = context.dispose.bind(context);
  context.dispose = () => {
    fontSet.removeEventListener('loadingdone', update);
    dispose();
  };
  return context;
}

// The transcript measures text on a canvas from these numbers, so they take the system font size the same way CSS does
// (@@@text-scale, mobile/textScale.ts). Read when a context is created; a change of the setting reloads the page.
function sessionChatConfig(phone: boolean): ChatConfig {
  const scale = (px: number) => phone ? scaledTextPx(px) : px;
  const roles = Object.fromEntries(Object.entries(DEFAULT_CONFIG.roles).map(([name, role]) => {
    const original = phone && name.startsWith('body') ? PHONE_CHAT_BODY_PX : role.size;
    const size = scale(original);
    return [name, { ...role, size, lineHeight: role.lineHeight * (size / original) }];
  })) as ChatConfig['roles'];
  return {
    ...DEFAULT_CONFIG,
    roles,
    fonts: {
      sans: [...(u19FontEnabled() ? [`'${U19_FONT}'`] : []), ...SESSION_CHAT_FONT_STACK.sans],
      mono: [...SESSION_CHAT_FONT_STACK.mono],
    },
  };
}

/**
 * Create the process-long ChatContext. Call once from the renderer bootstrap
 * (main.tsx) so the context's font-load hook fires at startup rather than on
 * first conversation open.
 *
 * ChatContext is a global singleton (theme, shared caches, measureEpoch).
 * Per-conversation state lives in ChatState, which is created separately.
 */
export function initSharedChatContext(): ChatContext {
  if (!shared) {
    preloadIssueMentionIcons();
    shared = createSessionChatContext();
  }
  return shared;
}

/**
 * A fresh ChatContext with the same services as the shared one. For a transcript that needs a layout of its
 * own: layout lives on the context (`ChatTranscript`'s `layout` prop sets it), so setting it on the shared one
 * would restyle every other transcript in the window (the phone's delivery cards, thinking rows).
 */
export function createSessionChatContext(phone = window.__guguFontScale !== undefined): ChatContext {
  return invalidateWhenU19FontLoads(createChatContext({
    actor: chatActor,
    folderFileSize: folderPictureSize,
    subscribeActors: subscribeSenderAvatars,
    locale: () => getSessionLocaleSnapshot().resolvedLocale,
    config: sessionChatConfig(phone),
    mentionProvider: chatMentionProvider,
    translator: (key, values) => translateSessionMessage(
      key === 'transcript.creditsExhausted' && !billingLinksAvailable()
        ? 'transcript.creditsExhaustedReadonly' : key, values),
    subscribeTranslator: subscribeSessionLocale,
    // #5048 「我是谁」经 window.__GUGU_SELF_IDENTITY__ 从咕咕壳送进来;桥缺席(独立打开的会话页)= 没人,
    // 投递卡退回信封事实。懒读:桥由 gugu 的 App 在登录态变化时装/更新。
    selfIdentity: () => readSelfIdentityBridge()?.getSnapshot() ?? null,
    subscribeSelfIdentity: (listener) => readSelfIdentityBridge()?.subscribe(listener) ?? (() => {}),
    // #6306 投递卡头像:读咕咕壳的本地身份缓存(与聊天页同一份、同一个投影),桥由咕咕壳在会话页 bundle 之前装上。
    // session:<id> 画这条会话的属主 agent(宿主花名册回答会话 → agent),所以两张表变了都要重读。
    senderAvatar: (fromId) => senderAvatarUrl(fromId),
    subscribeSenderAvatars,
    // App 代发的投递卡写 App 的名字:这台装着的 App、界面语言(store 的 appName);没装就是 null,卡上写 id;
    // 装着的还没读到就是 undefined,卡先不写这一段,下面的订阅读到后补上。
    appName: (appId) => {
      const installed = peekInstalledApps(LOCAL_HOST);
      return installed ? installed.appName(appId) : undefined;
    },
    subscribeAppNames: (listener) => {
      const stopList = installedApps.subscribe([LOCAL_HOST], () => listener());
      const stopLocale = subscribeLocale(listener);
      return () => { stopList(); stopLocale(); };
    },
    // 群里来的投递写群名(见 chat-name.ts);认不出来是 null,卡上只说「来自群聊」。
    chatName: chatDisplayName,
    chatKind: id => readChatSummary(resolveChatId(id) ?? id)?.kind ?? null,
    subscribeChatNames,
  }));
}

/**
 * Access the process-long ChatContext. Lazily initializes as a defensive
 * fallback if a consumer runs before bootstrap completes.
 */
export function getSharedChatContext(): ChatContext {
  return shared ?? initSharedChatContext();
}

function preloadIssueMentionIcons(): void {
  if (didPreloadIssueMentionIcons) return;
  didPreloadIssueMentionIcons = true;
  // 调用本身放进 then 里:没有会话页宿主桥时(手机壳)`rpc` 的桩是**同步抛**的,写成 `rpc.integrations.list().then(…)`
  // 那一抛越过下面的 catch,把 initSharedChatContext 整个抛掉 —— 手机上第一次展开的思考行因此一直空白,
  // 第二次才好(第二次 didPreload 已为真,跳过了这一步;2026-10-02 真机)。
  void Promise.resolve()
    .then(() => integrationsCatalog.fetch(LOCAL_HOST_KEY, getSessionLocaleSnapshot().resolvedLocale))
    .then(registerIssueMentionIcons)
    .catch(() => {
      // IntegrationsProvider also refreshes the registry after React mounts.
    });
}
