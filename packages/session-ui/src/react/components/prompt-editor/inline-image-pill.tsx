/**
 * InlineImagePill: the NodeView of an inline image (`extensions/inline-image.ts`).
 *
 *   [16px thumbnail] Image N
 *
 * Same shape as a file / skill pill. N is the picture's place among the pictures of this message, counted by CSS
 * (`counter(inline-image)`), so deleting the first one renumbers the rest without touching the document. The host numbers
 * the sent message the same way (document order). Hover shows the picture above the chip; a click opens it.
 */

import { cx } from '@session-ui/styles/utilities/cx';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { useState, type HTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { useUiPopupZIndex, useUiPortalContainerOrBody } from '@session-ui/react/lib/portal-container';
import { useMessages } from '../../localization/message-provider';
import { PreparedImage, useLocalPicture } from '../prepared-image';
import { ImageIcon } from '../../../icons';
import type { InlineImageAttrs } from './serialize';
import * as styles from './inline-image-pill.css';

/** `cell`: the chip clicked, so the picture opens out of the thumbnail it already shows. */
type InlineImageOptions = { onView?: (id: string, cell: HTMLElement) => void };

/**
 * The chip itself, wherever words that hold a picture are shown: the composer's node, and the queued-prompt band. Its
 * label is "Image N", N counted by the CSS counter `inline-image` of the box that holds the words. Until the picture
 * can be read (or when it cannot), an image icon stands in its place, never an empty box.
 */
export function InlineImageChip({ src, className, ...props }: { src?: string | null } & HTMLAttributes<HTMLSpanElement>) {
  const { translate } = useMessages();
  const picture = useLocalPicture(src);
  if (picture === 'preparing') return null;
  return (
    <span contentEditable={false} data-label={translate('composer.inlineImage')} {...props} className={cx(styles.pill, className)}>
      {src ? <PreparedImage picture={picture} src={src} alt="" draggable={false} className={styles.thumb} /> : <ImageIcon className={styles.thumbIcon} aria-hidden />}
    </span>
  );
}

type InlineImageViewProps = Omit<NodeViewProps, 'node'> & {
  node: Omit<NodeViewProps['node'], 'attrs'> & { attrs: Partial<InlineImageAttrs> };
};

export function InlineImagePill({ node, selected, extension }: InlineImageViewProps) {
  const id = node.attrs.id as string;
  const src = node.attrs.src as string | null;
  const name = (node.attrs.name as string | null) ?? '';
  // Portaled like every popup (portal-container.ts), so neither the editor's scroll box nor a stacking context around the
  // composer can clip or bury it; it then layers with the composer's menus by the one popup rule.
  const [preview, setPreview] = useState<{ left: number; bottom: number } | null>(null);
  const portal = useUiPortalContainerOrBody();
  const zIndex = useUiPopupZIndex('var(--z-popover)');
  const onView = (extension.options as InlineImageOptions).onView;
  return (
    <NodeViewWrapper as="span" className={styles.wrapper}>
      <InlineImageChip
        src={src}
        data-inline-image-id={id}
        title={name || undefined}
        className={cx(selected && styles.pillSelected)}
        onMouseEnter={(event) => {
          if (!src) return;
          const rect = event.currentTarget.getBoundingClientRect();
          setPreview({ left: rect.left, bottom: window.innerHeight - rect.top + 6 });
        }}
        onMouseLeave={() => setPreview(null)}
        onMouseDown={(event) => { if (onView) event.preventDefault(); }}
        onClick={(event) => { setPreview(null); onView?.(id, event.currentTarget); }}
      />
      {preview && src && createPortal(
        <span className={styles.preview} style={{ left: preview.left, bottom: preview.bottom, zIndex }} aria-hidden="true">
          <img src={src} alt="" draggable={false} className={styles.previewImage} />
        </span>,
        portal,
      )}
    </NodeViewWrapper>
  );
}
