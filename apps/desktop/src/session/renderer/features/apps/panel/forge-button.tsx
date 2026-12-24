import { useEffect, useRef } from 'react';
import { stopAnimationsOffscreen } from '@gugu/session-shared/animation-visibility';
import { SparklesFilled } from '@/lib/icons';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import './forge-button.css';

/** 「自定义专家」 on the market's bar: light runs round its edge and now and then a glint crosses its face. */
export function ForgeButton({ onClick }: { onClick: () => void }) {
  const { translate } = useSessionMessages();
  const light = useRef<HTMLSpanElement>(null);
  useEffect(() => stopAnimationsOffscreen(light.current!), []);
  return (
    <Button type="button" className="mk-forge-button" data-testid="expert-market-forge" onClick={onClick}>
      <span ref={light} className="mk-forge-light" aria-hidden><i /><b /></span>
      <SparklesFilled className="size-4" aria-hidden />
      {translate('forge.open')}
    </Button>
  );
}
