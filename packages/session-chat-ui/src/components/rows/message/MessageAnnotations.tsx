/** @jsxImportSource solid-js */
import { createEffect, createSignal, onCleanup } from 'solid-js';
import { messageQuoteLink } from '@gugu/core/shared/ui/messageQuote';
import type { TurnAnnotation } from '@gugu/core/shared/turnAnnotations';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import type { MeasureCtx } from '@session-chat/core/define';
import { useChatTranslator } from '@session-chat/localization';
import { CITATION_PAIR_GAP, CITATION_INSET, CITATION_LINE, citationTarget, mountMessageAnnotations } from '@session-chat/lib/message-citation';
import { CITATION_GROUP_GAP } from '@session-chat/styles/source-preview.css';
import { readableLabel } from '../readable-label';

export function annotationBodyLayout(annotations: readonly TurnAnnotation[] | undefined, ctx: MeasureCtx, width: number) {
  const size = ctx.theme.config.roles.body.size, line = ctx.theme.fonts.body.lineHeight;
  const pairs = (annotations ?? []).map(annotation => {
    const cite = citationTarget(annotation);
    const quote = cite && readableLabel(cite.excerpt.replace(/[^\S\n]+/g, ' '), ctx, width - CITATION_INSET, 12, CITATION_LINE);
    const comment = annotation.comment ? readableLabel(annotation.comment, ctx, width, size, line) : null;
    const heading = cite?.head ? readableLabel(cite.head, ctx, width - CITATION_INSET, 12, CITATION_LINE).width : 0;
    return {
      width: Math.min(width, Math.max(quote ? Math.max(quote.width, heading) + CITATION_INSET : 0, comment?.width ?? 0)),
      quoteHeight: quote ? Math.min(2 * CITATION_LINE, quote.height) + (cite?.head ? CITATION_LINE : 0) : 0,
      commentHeight: comment?.height ?? 0, comment: comment?.text, size, line,
    };
  });
  return {
    pairs,
    width: Math.max(0, ...pairs.map(pair => pair.width)),
    height: pairs.reduce((sum, pair) => sum + pair.quoteHeight + pair.commentHeight + (pair.quoteHeight && pair.commentHeight ? CITATION_PAIR_GAP : 0), 0)
      + CITATION_GROUP_GAP * Math.max(0, pairs.length - 1),
  };
}

export function MessageAnnotations(props: {
  annotations: readonly TurnAnnotation[];
  layout?: ReturnType<typeof annotationBodyLayout>;
}) {
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const commands = useCommands();
  const translate = useChatTranslator();
  createEffect(() => {
    const element = root(), reveal = commands().onConversationReply;
    if (element) onCleanup(mountMessageAnnotations(element, {
      annotations: props.annotations, layout: props.layout?.pairs, mine: true,
      label: translate('transcript.showOriginalMessage'),
      activate: source => source.kind === 'session' && reveal ? () => reveal(messageQuoteLink(source)) : undefined,
    }));
  });
  return <div ref={setRoot} />;
}
