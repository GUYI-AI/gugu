import type { CSSProperties } from 'react';
import { Folder } from '@/lib/icons';
import { cn } from '@renderer/utils/utils';
import { WORKSPACE_APP_ID } from '@shared/extensions/app-runtime-protocol';
import { appMonogram } from '@shared/extensions/catalog';

/**
 * The one glyph a card or row draws for an App: its icon when there is one, else a letter.
 * The Files App ships no icon: its mark is the folder glyph its tab draws (TabKindMark), in the text colour.
 *
 * The icon is never the bundle's own bytes: the privileged renderer only paints
 * what main re-encoded (`appIcons`, like the rail's and the tab's — see
 * extension-icon.ts) or the market's public icon. Without one, a letter is
 * enough to tell rows apart, and it costs nothing to trust. Refs #5265.
 */
export function AppMonogram({
  name,
  appId,
  iconDataUrl,
  size = 'md',
  broken = false,
  className,
  style,
}: {
  name: string;
  appId?: string;
  iconDataUrl?: string | null;
  size?: 'sm' | 'md' | 'lg';
  broken?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const sized = [size === 'sm' && 'is-small', size === 'lg' && 'is-large', className];
  if (appId === WORKSPACE_APP_ID) {
    return <span aria-hidden className={cn('xp-glyph', ...sized)} style={style}><Folder className="size-1/2" /></span>;
  }
  if (iconDataUrl && !broken) {
    return (
      <img src={iconDataUrl} alt="" aria-hidden loading="lazy" decoding="async" className={cn('xp-glyph-img', ...sized)} style={style} />
    );
  }
  return (
    <span aria-hidden className={cn('xp-glyph', ...sized, broken && 'is-broken')} style={style}>
      {broken ? '?' : appMonogram(name)}
    </span>
  );
}
