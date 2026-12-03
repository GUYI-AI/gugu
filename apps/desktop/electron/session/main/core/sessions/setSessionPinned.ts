import { writeSessionPin } from './session-pin-write';

// 桌面侧栏与手机置顶都经这一个写入口:渲染层据此当场挪行,手机的列表订阅也旁听这一条。
export function setSessionPinned(sessionId: string, isPinned: boolean): Promise<void> {
  return writeSessionPin(sessionId, { isPinned });
}
