import { useCallback, useContext, useLayoutEffect, useState } from 'react';
import { FullViewComposerContext } from '@renderer/features/tabs/full-view-composer';
import { useReportChatOnScreen } from '@/lib/onScreenChat';
import { chatPartSlotKey, chatSlotKey, readShellSlots, type ChatPart } from '@/lib/shellSlots';
import { SurfaceShownContext } from '@/lib/retainedSurface';

/**
 * 留一个格子给壳画一个对话(gugu-dev#181:对话块),壳那边是 components/ChatSlotHost.tsx。
 * 格子挂上就登记,摘掉就注销;格子里的东西归壳的那棵树管,这一侧 ❌ 往里放子元素。
 */
export function ChatSlot({ chatId, className }: { chatId: string; className?: string }) {
  // 这一格真摆在屏上(不在藏着的保留页 / 页签层里,任务页这一框也没被藏):报给壳,通知与「看见即已读」认它(lib/onScreenChat)。
  // 连同它在哪个 document 里(主窗或单独成窗的那扇):「当前那一个对话」认焦点所在的窗。
  const [doc, setDoc] = useState<Document | null>(null);
  useReportChatOnScreen(useContext(SurfaceShownContext) ? chatId : null, doc);
  const ref = useCallback((element: HTMLDivElement | null) => {
    readShellSlots()?.setSlot(chatSlotKey(chatId), element);
    if (element) setDoc(element.ownerDocument);
  }, [chatId]);
  // The block's full view floats the chat's own composer (@@@full-view-float): the shell, which draws the chat, is told where.
  const away = useContext(FullViewComposerContext)?.box ?? null;
  useLayoutEffect(() => {
    const slots = readShellSlots(), key = chatPartSlotKey('composer', chatId);
    if (!slots || !away) return undefined;
    slots.setSlot(key, away);
    return () => { if (slots.getSlots().get(key) === away) slots.setSlot(key, null); };
  }, [chatId, away]);
  return <div ref={ref} className={className} data-chat-slot={chatId} />;
}

/** 页签条上留给这个对话的一格(右端那排图标 / 对话块页签上的头像和名字),壳把群聊组件的那一部分画进来。 */
export function ChatPartSlot({ chatId, part, className }: { chatId: string; part: ChatPart; className?: string }) {
  const ref = useCallback((element: HTMLSpanElement | null) => readShellSlots()?.setSlot(chatPartSlotKey(part, chatId), element), [chatId, part]);
  return <span ref={ref} className={className} data-chat-part={part} />;
}
