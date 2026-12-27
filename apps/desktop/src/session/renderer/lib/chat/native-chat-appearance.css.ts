import { globalStyle, style } from '@vanilla-extract/css';
import { CHAT_COMPOSER_EDGE_FADE_PX } from '@gugu/session-chat-ui/layout-geometry';

/**
 * 会话页通用对话的外观(用户 2026-10-17 的原生聊天参考,Refs #7324;#7333 起消费全局 token)。
 * 字体(系统栈)与圆角(composer / 用户气泡 24,会话页 index.css 的 --chat-radius-thread)已经是全局取值,这里不再就地覆盖;
 * 主输入框只留轻边框(--border / --border-strong),不加外投影(用户 2026-10-19,Refs #7528)。
 * 对话专属绘制还包括用户气泡/停止钮反色、过程分隔线、日期居中和输入框上沿渐隐;几何与动作沿用宿主契约。
 */

/** Creation and in-session composers share the same appearance contract. */
export const nativeComposerAppearance = style({
  vars: {
    '--composer-border': 'var(--border)',
    '--composer-border-strong': 'var(--border-strong)',
  },
});

/** Native conversation appearance; see product spec (Refs #7324). */
export const nativeChatAppearance = style([nativeComposerAppearance, {
  vars: {
    '--chat-fg-body': 'var(--foreground)',
    '--chat-user-card-bg': 'var(--foreground)',
    '--chat-bubble-user': 'var(--foreground)',
    '--chat-bubble-user-fg': 'var(--background)',
  },
  // The native user bubble inverts the page surface; its code palette must invert with it.
  selectors: {
    '.emlight &': { vars: { '--chat-bubble-user-color-scheme': 'dark' } },
    '.emdark &': { vars: { '--chat-bubble-user-color-scheme': 'light' } },
  },
}]);

globalStyle(`${nativeChatAppearance} [data-slot="turn-process"]`, {
  position: 'relative',
});

// Paint the divider inside the measured row without shrinking its button.
globalStyle(`${nativeChatAppearance} [data-slot="turn-process"]::after`, {
  content: '""', position: 'absolute', left: 0, right: 0, bottom: 0,
  borderBottom: '1px solid var(--chat-border)', pointerEvents: 'none',
});

// Agent-centered sessions use a quiet footer disclosure instead of a process divider.
globalStyle(`${nativeChatAppearance} [data-chat-root][data-agent-conversation="true"] [data-slot="turn-process"]::after`, { display: 'none' });

globalStyle(`${nativeChatAppearance} [data-composer-action="stop"]`, {
  backgroundColor: 'var(--foreground)', color: 'var(--background)', borderColor: 'transparent',
});

// The native reference uses one quiet, centered date/time above the messages.
globalStyle(`${nativeChatAppearance} [data-slot="day-separator"]`, { justifyContent: 'center' });
globalStyle(`${nativeChatAppearance} [data-slot="day-separator-rule"]`, { display: 'none' });

// --chat-bg is the surface the transcript is drawn on. The desktop panel paints it itself; on the phone the
// transcript has no surface of its own and sits on the phone page (--ta-panel-bg), so its page color is that one.
// Otherwise the fades below paint a lighter strip wherever the session palette's page step differs from the
// phone's (the phone page is its own gradient, not the session palette's --bg).
globalStyle(`${nativeChatAppearance}:is([data-phone-shell] *)`, { vars: { '--chat-bg': 'var(--ta-panel-bg)' } });

// The composer's fades soften the messages scrolling behind it. They do not intercept input or change measured row
// heights, and follow the actual composer layer as drafts and attachments change its height. The top edge fades by
// mask on the scroller itself (tokens.css .gg-scroll-top-fade, set by ChatTranscript).

const bottomComposer = `${nativeChatAppearance} [data-chat-composer-placement="bottom"]`;
const desktopComposerColumn = `${bottomComposer} > :last-child:not([data-phone-shell] *)`;

// Every visible box at the top of the composer stack draws its own fade, at its own width: the input card's comes
// from the column, anchored to the card's top edge and covering its top corners; a band above the card (the
// schedule tray) draws its own. A message behind is never cut into a separate sliver: beside a narrower band it
// runs on until the card's own fade. Without a band the card's top is the column's top. The phone's composer
// spans the screen, and so does its fade (below).
const composerAnchor = '--gugu-session-composer';
const composerEdgeFade = { content: '""', position: 'absolute', left: 0, right: 0, zIndex: -1, pointerEvents: 'none' } as const;

globalStyle(desktopComposerColumn, { position: 'relative' });
globalStyle(`${desktopComposerColumn} [data-slot="composer"]`, { anchorName: composerAnchor });
globalStyle(`${desktopComposerColumn}::before`, {
  ...composerEdgeFade,
  top: `calc(anchor(${composerAnchor} top) - ${CHAT_COMPOSER_EDGE_FADE_PX}px)`,
  bottom: `calc(anchor(${composerAnchor} top) - var(--radius-thread))`,
  background: 'linear-gradient(to top, var(--chat-bg) var(--radius-thread), transparent)',
});

// Seal the gap below the card and the outside of its two bottom corners, leaving its top fade, side gutters and pointer
// routing unchanged.
globalStyle(`${desktopComposerColumn}::after`, {
  ...composerEdgeFade,
  top: `calc(anchor(${composerAnchor} bottom) - var(--radius-thread))`,
  bottom: 0,
  background: 'var(--chat-bg)',
});

globalStyle(`${desktopComposerColumn} > [data-composer-band]`, { position: 'relative' });
// A band's fade covers only the straight part of its top edge (inset by the band's own corner radius), so beside
// its rounded corners a message behind wraps around the curve instead of meeting a square tip.
globalStyle(`${desktopComposerColumn} > [data-composer-band]::before`, {
  ...composerEdgeFade,
  left: 'var(--composer-band-radius, 0px)',
  right: 'var(--composer-band-radius, 0px)',
  bottom: '100%',
  height: CHAT_COMPOSER_EDGE_FADE_PX,
  background: 'linear-gradient(to top, var(--chat-bg), transparent)',
});

// The phone's composer and everything below it is backed, with the fade over its top edge; the cards above it stay
// see-through. Drawn from the composer, not from the input card inside it: that card clips what is drawn outside it, so
// the messages showed under the key row and ended on a hard edge. No `top`: it starts where the composer does.
globalStyle(`${bottomComposer}:is([data-phone-shell] *) [data-slot="composer"]:not([data-phone-expanded])::before`, {
  content: '""',
  position: 'absolute',
  zIndex: -1,
  left: '50%',
  width: '100vw',
  height: '100vh',
  marginTop: -CHAT_COMPOSER_EDGE_FADE_PX,
  transform: 'translateX(-50%)',
  background: `linear-gradient(to bottom, transparent, var(--chat-bg) ${CHAT_COMPOSER_EDGE_FADE_PX}px)`,
  pointerEvents: 'none',
});

// The composer with its keys in a row under the input: the input bar clips what is drawn outside it, so the whole composer
// carries the fade above and the solid page color behind it, down past the keys, the slot's bottom gap and the safe area.
const phoneDraft = `${bottomComposer}:is([data-phone-shell] *) [data-slot="composer"][data-phone-chat-draft]:not([data-phone-expanded])`;
globalStyle(phoneDraft, { position: 'relative' });
globalStyle(`${phoneDraft}::before`, {
  ...composerEdgeFade,
  left: '50%',
  right: 'auto',
  width: '100vw',
  transform: 'translateX(-50%)',
  top: -CHAT_COMPOSER_EDGE_FADE_PX,
  height: '100vh',
  background: `linear-gradient(to bottom, transparent, var(--chat-bg) ${CHAT_COMPOSER_EDGE_FADE_PX}px)`,
});
