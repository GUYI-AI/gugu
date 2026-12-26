import { useState } from 'react';
import { AppMonogram } from './app-monogram';

/** `round`: an expert's face. */
export function MarketAppIcon({ name, iconUrl, round }: { name: string; iconUrl?: string | null; round?: boolean }) {
  const [loadedUrl, setLoadedUrl] = useState<string>();
  const loaded = !!iconUrl && loadedUrl === iconUrl;
  return (
    <span className="mk-icon mk-market-extension-icon" data-round={round || undefined}>
      {!loaded && <AppMonogram name={name} />}
      {iconUrl && <img
        src={iconUrl}
        alt=""
        aria-hidden
        loading="lazy"
        decoding="async"
        className="xp-glyph-img"
        data-loaded={loaded}
        onLoad={() => setLoadedUrl(iconUrl)}
        onError={() => setLoadedUrl(undefined)}
      />}
    </span>
  );
}
