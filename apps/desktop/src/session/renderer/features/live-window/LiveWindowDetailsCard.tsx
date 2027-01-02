import { useContext, useEffect, useMemo, useRef } from 'react';
import { observer } from 'mobx-react-lite';
import { Maximize2 } from '@/lib/icons';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { sessionAgentBindings } from '../sessions/stores/session-agent-bindings';
import { remoteHostsStore } from '../remote-hosts/remote-hosts-store';
import { desktopLiveWindowTransport } from './desktop-transport';
import { useLiveWindowConversation } from './use-live-window-conversation';
import { useLiveWindowLabels } from './desktop-labels';
import type { LiveWindowConversation } from './conversation';
import { DetailsGroupTitle } from '@/components/details/DetailsParts';
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { PROJECTION_HOLD } from '@/session/app-runtime/projection-client';

/**
 * 第 16 版 #43「它的电脑」:详情开头的一张小卡片 —— 缩略图 + 一行状态,只在 agent 真用到浏览器 / 电脑时出现
 * (同一条 live-window 对话,同一个 headerSource 判据,和会话页签条上那颗一样)。点它 = 那颗的同一个动作:打开它的画面。
 */
export const LiveWindowDetailsCard = observer(function LiveWindowDetailsCard({ projectId, sessionId }: { projectId: string; sessionId: string }) {
  const binding = sessionAgentBindings.bindingFor(sessionId);
  return binding ? <BoundCard projectId={projectId} sessionId={sessionId} agentId={binding.agentUserId} /> : null;
});

const BoundCard = observer(function BoundCard({ projectId, sessionId, agentId }: { projectId: string; sessionId: string; agentId: string }) {
  const shown = useContext(SurfaceShownContext);
  const t = useLiveWindowLabels();
  const machine = machineRegistry.machineOf(projectId);
  const connected = !machine || remoteHostsStore.connectionState(machine) === 'connected';
  const transport = useMemo(() => desktopLiveWindowTransport(machine), [machine]);
  const live = useLiveWindowConversation({ context: { conversationId: sessionId, sessionId, deviceId: machine ?? 'local', agentId, privateAgentChat: true, shown },
    platform: 'desktop', connected, transport });
  const source = live.headerSource;
  if (!source) return null;
  const status = t(!live.connected ? 'disconnected' : live.operating
    ? source.kind === 'browser' ? 'usingBrowser' : 'usingComputer' : source.kind === 'browser' ? 'web' : 'computer');
  return (
    <>
    <DetailsGroupTitle>{t('computer')}</DetailsGroupTitle>
    <ButtonPrimitive data-testid="details-computer-card" data-kind={source.kind} title={t(live.visible ? 'hide' : 'show')} aria-pressed={live.visible}
      onClick={() => live.dispatch({ type: 'toggle-window' })}
      className="mx-auto mb-[22px] block w-[260px] overflow-hidden rounded-[var(--radius-surface)] bg-[var(--card)] text-left shadow-[0_0_0_1px_var(--border),var(--shadow-lift)]">
      <span aria-hidden className="relative block h-[146px] overflow-hidden bg-[var(--muted)]">
        <LiveFrameMirror conversation={live.conversation} sourceId={source.id} />
      </span>
      <span className="flex items-center gap-2 px-3 py-[10px] text-[length:var(--font-body)]">
        <span className={`size-[7px] shrink-0 rounded-full ${live.operating ? 'bg-[var(--ok)]' : 'bg-[var(--faint-fg)]'}`} />
        <span className="min-w-0 flex-1 truncate">{status}</span>
        <Maximize2 className="size-3.5 text-[var(--muted-fg)]" />
      </span>
    </ButtonPrimitive>
    </>
  );
});

/**
 * The source's real picture, as the chat's small live window shows it (img55): the projection plays it in one <video>
 * inside the conversation's picture element; this plays that video's stream again — ❌ moving the element (the small
 * window would go blank) or opening a second projection of the same source.
 */
function LiveFrameMirror({ conversation, sourceId }: { conversation: LiveWindowConversation; sourceId: string }) {
  const mirror = useRef<HTMLVideoElement>(null);
  const picture = conversation.picture(sourceId);
  useEffect(() => {
    if (!picture) return;
    const read = () => {
      const source = picture.querySelector('video')?.srcObject ?? null;
      if (mirror.current && mirror.current.srcObject !== source) {
        mirror.current.srcObject = source;
        void mirror.current.play().catch(() => {});
      }
    };
    read();
    // The projection is about to end its connection: this copy keeps the last picture too.
    const hold = () => mirror.current?.pause();
    // A media element's events do not bubble: they are caught on the way down.
    picture.addEventListener(PROJECTION_HOLD, hold, true);
    picture.addEventListener('loadstart', read, true);
    const observer = new MutationObserver(read);
    observer.observe(picture, { subtree: true, childList: true });
    return () => {
      picture.removeEventListener(PROJECTION_HOLD, hold, true);
      picture.removeEventListener('loadstart', read, true);
      observer.disconnect();
    };
  }, [picture]);
  return picture ? <video ref={mirror} autoPlay muted playsInline className="block h-full w-full object-cover object-top" /> : null;
}
