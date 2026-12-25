import { CN_BUILD } from '@gugu/core/shared/region';
import { translateSessionMessage } from '@renderer/localization/locale-store';

/**
 * The China edition says under every agent session that what it shows is AI-written (标识办法 art. 4). On its own
 * backing: messages scroll behind the composer.
 */
export function AiNotice() {
  return CN_BUILD ? <p data-testid="session-ai-notice" className="pointer-events-auto relative mx-auto mt-1 w-fit rounded-full bg-[var(--chat-bg)] px-2 text-center text-[length:var(--font-caption)] leading-[18px] text-foreground-muted">{translateSessionMessage('composer.aiNotice')}</p> : null;
}
