import { useState, type AnimationEvent, type ReactNode } from 'react';
import { PhoneChatArrowUp } from '../../../icons';

/** The signed key row. Send grows in as the draft starts and shrinks away with it, and the other keys slide to make its room. */
export function PhoneDraftTools({ send, children }: { send: ReactNode; children: ReactNode }) {
  const shown = Boolean(send);
  const [was, setWas] = useState(shown);
  const [motion, setMotion] = useState<'enters' | 'leaves'>();
  if (was !== shown) {
    setWas(shown);
    setMotion(shown ? 'enters' : 'leaves');
  }
  const settle = (event: AnimationEvent) => {
    if (event.animationName.startsWith('gg-phone-send-room')) setMotion(undefined);
  };
  return <div data-slot="composer-phone-chat-tools" data-phone-send-motion={motion} onAnimationEnd={settle}>
    {children}
    {send}
    {motion === 'leaves' && <span data-phone-send-leaving="" aria-hidden="true"><PhoneChatArrowUp /></span>}
  </div>;
}

/** Keep the label's intrinsic width even when only the icon is visible, so a wider row can restore it. */
export function fitPhonePermission(mode: HTMLSpanElement | null) {
  const slot = mode?.parentElement;
  if (!mode || !slot) return;
  const fit = new ResizeObserver(() => mode.toggleAttribute('data-icon-only', mode.clientWidth > slot.clientWidth));
  fit.observe(mode);
  fit.observe(slot);
  return () => fit.disconnect();
}
