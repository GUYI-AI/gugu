/** @jsxImportSource solid-js */
/**
 * html — text rendered by the shared markdown dialect, measured in the DOM.
 *
 * The painted element carries the same classes, font and width as the offscreen
 * measurement (layout.ts), so `measure()` equals the painted height. What the
 * paint adds on top never moves a box:
 *  - mention icons fill a fixed-size slot the measurement already reserved;
 *  - code is coloured in place (monospace, no wrap);
 *  - a figure is drawn in the box the measurement sized (figures.ts).
 */

import { useCaches } from '@session-chat/components/contexts/CachesContext';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { useStreaming } from '@session-chat/components/contexts/StreamContext';
import { useTheme } from '@session-chat/components/contexts/ThemeContext';
import { BlockFrame } from '@session-chat/components/engine/block-frame';
import { FileMark, MentionAtIcon, MentionIssueIcon, MentionSymbolIcon } from '@session-chat/components/primitives/icons';
import { defineBlock } from '@session-chat/components/rows/markdown/block-def';
import { highlightCodeBlocks } from '@session-chat/core/highlight/highlighter';
import { drawFigures } from '@session-chat/core/markdown/figures';
import { copyCodeOnClick } from '@session-chat/core/markdown/code-copy';
import type { Measured, MeasureCtx } from '@session-chat/core/define';
import type { HtmlLeafLayout } from '@session-chat/core/layout/layout-types';
import type { HtmlBlock } from '@session-chat/core/markdown/document';
import { hookLinkIconFallback } from '@gugu/session-shared/markdown/dialect';
import { useChatTranslator } from '@session-chat/localization';
import { useViewShown } from '@session-chat/view-visibility';
import { createEffect, createMemo, createRoot, on, onCleanup, untrack } from 'solid-js';
import { render } from 'solid-js/web';
import { applyBodyType, applyDetails, holdPictures, htmlBlockClass, measureHtml } from './layout';
import { drawPictures, pictureKey } from './pictures';

const KIND_ICONS = { issue: MentionIssueIcon, symbol: MentionSymbolIcon } as const;
type MentionKind = 'file' | 'issue' | 'symbol' | 'custom';

function hydrateMentionIcons(root: HTMLElement): () => void {
  const disposers: (() => void)[] = [];
  for (const slot of root.querySelectorAll<HTMLElement>('.gg-md-mention-icon')) {
    const { icon, iconUrl, iconName } = slot.dataset;
    if (icon === 'url' && iconUrl) {
      const img = document.createElement('img');
      img.src = iconUrl;
      img.alt = '';
      slot.appendChild(img);
    } else if (icon === 'file') {
      disposers.push(render(() => <FileMark name={iconName ?? ''} size={12} ink />, slot));
    } else {
      const Icon = KIND_ICONS[icon as keyof typeof KIND_ICONS] ?? MentionAtIcon;
      disposers.push(render(() => <Icon />, slot));
    }
  }
  return () => disposers.forEach((dispose) => dispose());
}

function HtmlBlockView(props: { node: Measured<HtmlLeafLayout> }) {
  const commands = useCommands();
  const caches = useCaches();
  const streaming = useStreaming();
  const theme = useTheme();
  const translate = useChatTranslator();
  const viewShown = useViewShown();
  let root!: HTMLDivElement;
  hookLinkIconFallback();

  // The block stays mounted across re-measures of the same source block (domFromContentOnly): a width change only
  // moves and resizes its frame. What is painted follows the html (a collapsed block's is empty) and the theme's type.
  createEffect(() => applyBodyType(root, theme()));
  // A memo, so a re-measure that hands over the same html notifies nothing.
  const html = createMemo(() => {
    const { raw, html } = props.node.layout;
    return html && (raw.paragraph?.start.html ?? html);
  });
  createEffect(
    on(
      html,
      (html) => {
        const id = untrack(() => props.node.layout.id);
        root.innerHTML = html;
        onCleanup(hydrateMentionIcons(root));
        // The chat files its pills link: the host reads them, and the block is built again with what it read.
        const files = untrack(() => props.node.layout.raw.fileLinks);
        const shown = files && commands().onFileLinksShown?.(files);
        if (shown) onCleanup(shown);
        for (const button of root.querySelectorAll('[data-gg-copy]')) button.setAttribute('aria-label', translate('transcript.copyCode'));
        const figure = untrack(() => props.node.layout.raw.figure);
        if (figure?.kind === 'pictures') {
          const key = pictureKey(id, figure.source);
          holdPictures(root, untrack(() => caches.htmlRenderHeight(key, root.clientWidth)));
          onCleanup(drawPictures(root, {
            key,
            read: (path) => commands().readOutputImage?.({ kind: 'file', path }) ?? Promise.resolve(null),
            report: (height) => caches.setHtmlRenderHeight(key, root.clientWidth, height),
            view: commands().onViewAttachment && (({ path, name, url, thumb }) => commands().onViewAttachment?.({ attachment: { id: `${id}:${path}`, name, kind: 'image', dataUrl: url }, itemId: id, source: 'tool-output', thumb })),
          }));
        } else if (figure) {
          onCleanup(drawFigures(root, {
            labels: {
              diagram: translate('transcript.mermaidDiagram'),
              diagramFailed: translate('transcript.mermaidError'),
              viewDiagram: translate('transcript.viewMermaid'),
              viewSvg: translate('transcript.viewSvg'),
              page: translate('transcript.htmlRenderTitle'),
              expandPage: translate('transcript.htmlRenderExpand'),
              closePage: translate('transcript.htmlRenderClose'),
            },
            peekMermaid: caches.peekMermaid,
            renderMermaid: caches.renderMermaid,
            pageHeight: (source, width) => untrack(() => caches.htmlRenderHeight(source, width)),
            setPageHeight: caches.setHtmlRenderHeight,
            watchShown: changed => createRoot(dispose => {
              createEffect(() => changed(viewShown()));
              return dispose;
            }),
            openLink: (url) => void (commands().onOpenLink?.(url) || window.open(url, '_blank', 'noopener,noreferrer')),
            reply: commands().onPageReply && {
              label: translate('transcript.htmlRenderReplyAs'), send: translate('transcript.htmlRenderReplySend'), cancel: translate('transcript.htmlRenderReplyCancel'),
              ready: () => commands().canPageReply?.() ?? true,
              submit: (text) => commands().onPageReply?.(text),
            },
            viewMermaid: (chart, thumb) => commands().onViewMermaid?.({ chart, blockId: id, source: 'mermaid-block', thumb }),
            viewSvg: commands().onViewSvg && ((svg, thumb) => commands().onViewSvg?.(svg, thumb)),
            servePage: commands().servePage,
            showZoom: commands().showZoom,
          }));
        }
        // While the reply is written its last code block grows with every paint: it is coloured once it is whole.
        highlightCodeBlocks(root, caches, streaming?.() ? root.querySelector<HTMLElement>(':scope > .gg-md-code:last-child pre > code') : null);
      },
    ),
  );

  // A toggle changes the measured box, never the identity of its focused summary.
  createEffect(() => applyDetails(root, props.node.layout.details));

  // Only the appended inline content is new. Leave the earlier nodes and their native selection in place.
  createEffect((painted: number) => {
    const { raw, html } = props.node.layout;
    if (!html || !raw.paragraph) return 0;
    const { inline } = raw.paragraph;
    if (inline.length > painted) {
      const added = document.createElement('template');
      added.innerHTML = inline.slice(painted);
      root.lastElementChild!.append(added.content);
    }
    return inline.length;
  }, 0);

  const onClick = (event: MouseEvent) => {
    const target = event.target as Element;
    const mention = target.closest<HTMLElement>('.gg-md-mention[data-mention-kind]');
    if (mention) {
      // A file pill is read the way a link is (App 引用 pill, 148 17:03): one pointing at a group's file — `gugu-file://`,
      // maybe with a place — opens there, as that link's click does; only a path on this computer is the host's file.
      if (mention.dataset.mentionKind === 'file' && commands().onOpenLink?.(mention.dataset.mentionId ?? '')) return;
      commands().onClickMention?.({
        id: mention.dataset.mentionId ?? '',
        label: mention.dataset.mentionLabel ?? mention.textContent,
        kind: mention.dataset.mentionKind as MentionKind,
        itemId: props.node.layout.id,
        source: 'prose-mention',
      });
      return;
    }
    // A markdown link the sanitizer kept without its address still looks like a link: its click is said, not dropped.
    if (target.closest('a[data-pane-opener]:not([href])')) {
      event.preventDefault();
      commands().onUnopenableLink?.();
      return;
    }
    const write = (code: string) => Promise.resolve(commands().writeClipboardText?.(code) ?? Promise.reject(new Error('The transcript host does not provide clipboard writing')));
    if (copyCodeOnClick(target, write, (error) => commands().onCopyError?.(error))) return;
    const link = target.closest<HTMLAnchorElement>('a[href]');
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute('href') ?? '';
    if (href.startsWith('#')) return;
    if (commands().onOpenLink?.(href)) return;
    const kind = commands().classifyLink?.(href);
    if (kind?.kind === 'workspace-file') {
      commands().onOpenFile?.({ path: kind.path, itemId: props.node.layout.id, source: 'prose-link', ...(kind.at ? { at: kind.at } : {}) });
    } else if (!commands().onOpenWebLink?.(href, event)) window.open(href, '_blank', 'noopener,noreferrer');
  };

  return (
    <BlockFrame layout={props.node.layout}>
      <div ref={root} class={htmlBlockClass(props.node.layout.raw)} onClick={onClick} />
    </BlockFrame>
  );
}

export const htmlBlockDef = defineBlock<HtmlBlock, HtmlLeafLayout>({
  kind: 'html',
  // Pictures sit close to the words that introduce them.
  margin: (block) => (block.figure?.kind === 'pictures' ? { top: 8, bottom: 16 } : block.figure ? { top: 16, bottom: 16 }
    // A formula or a figure ends the block before; a heading that opens the next one still opens a section.
    : { top: /^<h[12]/.test(block.html) ? 24 : /^<h[3-6]/.test(block.html) ? 20 : 6, bottom: 6 }),

  measure(block: HtmlBlock, ctx: MeasureCtx): Measured<HtmlLeafLayout> {
    const width = Math.max(1, ctx.width);
    // A reactive read: the block is measured again when its page reports its height.
    const figure = block.figure;
    const reported = figure?.kind === 'pictures' ? pictureKey(block.id, figure.source) : figure?.kind === 'html-render' ? figure.source : undefined;
    const details = block.disclosures?.map(id => ({ id, open: ctx.expanded(id) }));
    const metrics = measureHtml(block, width, ctx.theme, reported === undefined ? undefined : ctx.caches.htmlRenderHeight(reported, width), details);
    // A diagram and a page fill the row; a figure and text are as wide as they are.
    const contentWidth = figure && figure.kind !== 'svg' ? width : metrics.width;
    const layout: HtmlLeafLayout = {
      kind: 'html',
      id: block.id,
      top: 0,
      height: metrics.height,
      contentWidth,
      html: block.html,
      raw: block,
      details,
    };
    return { height: metrics.height, width: contentWidth, layout };
  },

  domFromContentOnly: true,
  Render: HtmlBlockView,
});
