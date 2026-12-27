import { useRef, useState } from 'react';
import { keepMarketIcon, marketIcon } from '@/lib/files/webImage';
import { useReplica } from '@/lib/replica';
import { AppMonogram } from './app-monogram';

/** The address to draw: `kept` = another site's icon, drawn from this device's copy once there is one. Held while shown. */
function useIconSource(iconUrl: string | null | undefined, kept: boolean) {
  const reading = useReplica(marketIcon, kept && iconUrl ? [iconUrl] : null);
  const held = useRef<{ of: string; src: string }>(undefined);
  const now = !kept ? iconUrl : reading.state === 'value' ? reading.value : reading.state === 'error' ? iconUrl : undefined;
  if (iconUrl && now && held.current?.of !== iconUrl) held.current = { of: iconUrl, src: now };
  return held.current && held.current.of === iconUrl ? held.current.src : undefined;
}

/** `round`: an expert's face. `hero`: the large one heading a page. */
export function MarketAppIcon({ name, iconUrl, round, hero, kept = false }: {
  name: string; iconUrl?: string | null; round?: boolean; hero?: boolean; kept?: boolean;
}) {
  const src = useIconSource(iconUrl, kept);
  const [loadedSrc, setLoadedSrc] = useState<string>();
  const loaded = !!src && loadedSrc === src;
  return (
    <span className={hero ? 'mk-icon mk-market-extension-icon is-hero' : 'mk-icon mk-market-extension-icon'} data-round={round || undefined}>
      {!loaded && <AppMonogram name={name} />}
      {src && <img
        key={src}
        // A picture the page already holds is shown in this frame, without the monogram in between.
        ref={(image) => { if (image?.complete && image.naturalWidth) setLoadedSrc(src); }}
        src={src}
        alt=""
        aria-hidden
        loading={src.startsWith('blob:') ? 'eager' : 'lazy'}
        decoding="async"
        className="xp-glyph-img"
        data-loaded={loaded}
        onLoad={() => {
          setLoadedSrc(src);
          if (kept && src === iconUrl) void keepMarketIcon(src);
        }}
        onError={() => setLoadedSrc(undefined)}
      />}
    </span>
  );
}
