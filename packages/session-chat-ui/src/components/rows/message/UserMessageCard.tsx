/** @jsxImportSource solid-js */
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { StreamContext, createStreamAnimation } from '@session-chat/components/contexts/StreamContext';
import { useTurnState } from '@session-chat/components/contexts/TurnStateContext';
import { BlockStackView } from '@session-chat/components/primitives/BlockStackView';
import { clipTrackedHeight, isCardAnimating } from '@session-chat/components/primitives/card-clip';
import { FileMark, IconStop } from '@session-chat/components/primitives/icons';
import type { StackLayout } from '@session-chat/core/compose';
import type { Measured, MeasureCtx, RenderCtx } from '@session-chat/core/define';
import { layoutBlockStack } from '@session-chat/core/layout/block-stack';
import { blockPlainText } from '@session-chat/core/markdown/plain-text';
import { pxTokens } from '@session-chat/styles/px-tokens';
import { vars as themeVars } from '@session-chat/styles/theme.css';
import { assignInlineVars } from '@vanilla-extract/dynamic';
import { fileRowBox, fileRowStyle } from '@gugu/session-shared/file-row';
import '@gugu/session-shared/file-row.css';
import { For, Show, createEffect, createMemo, createResource, createSignal, onCleanup, type JSX } from 'solid-js';
import type { ChatAttachment, ChatMessage } from '@session-chat/model';
import {
  actionGap, attachStripHeight,
  effectiveMessageVars, messageAttachmentGap,
  type MessageVars,
  userAvailableWidth,
  userInnerWidth,
  userPillWidth,
  replyMarkRoom,
} from './metrics';
import { isDoubleColumnLayout } from '@session-chat/core/layout/preset';
import { srOnly } from './message.css';
import { useChatTranslator } from '@session-chat/localization';
import { conversationDestinationLayout } from './conversation-destination';
import { ConversationDestination } from './ConversationDestination';
import { UserMessageActions } from './UserMessageActions';
import { CONVERSATION_EXPAND_H, conversationBubbleKey, conversationCanCollapse, conversationTailLane } from './conversation-body';
import { UserMessageEditor } from './UserMessageEditor';
import { SentMessageBodies, sentBodiesLayout } from './SentMessageBodies';
import { InputSendStatus } from './InputSendStatus';
import { rvAttributes, saidMarker } from '@session-chat/state/rv-marker';
import { CITATION_GAP } from '@session-chat/lib/message-citation';
import { annotationBodyLayout, MessageAnnotations } from './MessageAnnotations';
import { messageEditorMetrics } from './message-editor-metrics';
import {
  attachmentStrip,
  userMessageRoot,
  card,
  cardFadeOverlay,
  cardVars,
  stopButtonOverlay,
  userCardGroup,
  userMessageExpand,
  userMessageExpandRow,
} from './user-message.css';

type UserMessageCardProps = {
  data: ChatMessage;
  ctx: RenderCtx;
  vars: MessageVars;
  conversation?: boolean;
  sender?: () => string | null;
  bubbleReference?: () => JSX.Element;
};

function useUserMessageTextMount(
  props: UserMessageCardProps,
  commands: ReturnType<typeof useCommands>,
  hasBubble: () => boolean,
) {
  const [textRoot, setTextRoot] = createSignal<HTMLDivElement>();
  const [menuRoot, setMenuRoot] = createSignal<HTMLDivElement>();
  // A message of files alone draws no bubble: its file strip carries the message menu (quote, copy, forward) instead.
  const [stripRoot, setStripRoot] = createSignal<HTMLDivElement>();
  const textMount = createMemo(() => commands().onMessageTextMount);
  const textMessageId = createMemo(() => props.data.id);
  createEffect(() => {
    // A ref outlives its element: the bubble drawn before the first measure leaves its text root behind once it goes.
    const strip = stripRoot(), drawn = hasBubble(), root = drawn ? textRoot() : strip, bubble = drawn ? menuRoot() : strip, mount = textMount(), itemId = textMessageId();
    if (!props.conversation || !root || !mount) return;
    // The attachment strip above a bubble is the message's too: a press on one of its files is about that file (@@@menu-target).
    const cleanup = mount({ root, menuRoot: bubble, ...(drawn && strip ? { files: strip } : {}), itemId, message: () => props.data, sender: () => props.sender?.() ?? null, commands });
    if (cleanup) onCleanup(cleanup);
  });
  return { setTextRoot, setMenuRoot, setStripRoot };
}

function useUserMessageGeometry(props: UserMessageCardProps) {
  const mCtx = () => props.ctx.measureCtx?.();
  // Layout-resolved geometry (#4874): `base` narrows padding, drops the border
  // and reserves a left gutter. Same helper as measureMessage so the painted
  // box and the reserved row height come from one set of numbers.
  const layout = () => mCtx()?.theme.layout;
  const vars = () => effectiveMessageVars(props.vars, layout());
  const availableWidth = () => {
    const c = mCtx();
    return c ? userAvailableWidth(c.width, layout()) : 0;
  };
  const innerWidth = () => (mCtx() ? userInnerWidth(availableWidth(), vars()) : 0);
  return { mCtx, layout, vars, availableWidth, innerWidth };
}

function useUserMessageTurn(props: UserMessageCardProps, commands: ReturnType<typeof useCommands>) {
  const turn = useTurnState();
  const isCurrent = () => turn.currentMessageId() === props.data.id;
  /** 这一条就是正在跑的那一轮 —— 卡片高亮用它，与宿主接没接停止回调无关。 */
  const isGenerating = () => !commands().canDiscardSend?.(props.data.id) && isCurrent() && turn.turnStatus() === 'generating';
  /**
   * 停止按钮多一道门：宿主必须真的注入了 `onStop`。
   *
   * 在此之前它只看 `isGenerating()`，而唯一的产品宿主
   * （`acp-chat-panel.tsx` 的 `transcriptCommands`）从来没注入过 `onStop`
   * ⇒ `commands().onStop?.(...)` 在 `?.` 上短路，**这颗按钮按下去什么都不会发生**
   * （#3498 查出来的；与 #3500 是同一个形状）。composer 上那颗停止按钮走的是另一条路、
   * 一直是通的，正好把这颗死按钮掩护成「看起来能停」。
   * ⇒ 现在「没接回调」在结构上等于「不渲染控件」，而不是靠人记得去接。
   */
  const showStop = () => !props.data.guguDelivery && isGenerating() && Boolean(commands().onStop);
  return { isGenerating, showStop };
}

function useUserMessageEditor(
  props: UserMessageCardProps,
  commands: ReturnType<typeof useCommands>,
  { mCtx }: ReturnType<typeof useUserMessageGeometry>,
) {
  const edit = () => {
    if (props.data.guguDelivery) return undefined;
    const current = commands().editingMessage;
    return current?.itemId === props.data.id ? current : undefined;
  };
  const editorMetrics = () => {
    const ctx = mCtx();
    return ctx ? messageEditorMetrics(edit()?.text ?? '', ctx) : { height: 120, textHeight: 48 };
  };
  return { edit, editorMetrics };
}

function useUserMessageContent(
  props: UserMessageCardProps,
  { mCtx, vars, availableWidth, innerWidth }: ReturnType<typeof useUserMessageGeometry>,
) {
  // One parse path for layout and copy text: a full parse drops the streaming record, so every
  // chunk would re-parse the reply and remount its settled blocks (and lose a selection in them).
  const parse = (ctx: MeasureCtx) => (props.data.streaming ? ctx.caches.parseBlocksStreaming : ctx.caches.parseBlocks)(props.data.id, props.data.text);

  // An agent reply drawn in this card streams as it does in AssistantRender: its new text fades in. Read once at mount, as there: a row mounted for a committed message never animates.
  const streamAnimation = createStreamAnimation(() => props.data.text, () => props.data.streaming === true);

  /** What the agent sent to people is drawn by the host's MessageBody in slots (`SentMessageBodies`), not as text here. */
  const bodies = () => props.data.receivedMessages ?? props.data.sentMessages;
  const sent = createMemo(() => {
    const ctx = mCtx(), messages = bodies();
    return ctx && messages?.length ? sentBodiesLayout(messages, ctx, innerWidth()) : null;
  });
  const annotations = createMemo(() => {
    const ctx = mCtx();
    return ctx && props.data.annotations?.length && !sent() ? annotationBodyLayout(props.data.annotations, ctx, innerWidth()) : null;
  });
  /** The reply mark's room in the bubble: the same call the row's measure makes. */
  const markRoom = (ctx: MeasureCtx) => replyMarkRoom(parse(ctx), ctx.replyMarkInBubble);
  const stack = createMemo<Measured<StackLayout> | null>(() => {
    const ctx = mCtx();
    if (!ctx || sent()) return null;
    const { blocks } = markRoom(ctx);
    if (blocks.length === 0) return null;
    const innerCtx = { ...ctx, width: innerWidth() };
    return layoutBlockStack(blocks, innerCtx, { isCollapsed: ctx.isCollapsed });
  });

  /**
   * 卡片自己的高度 —— **不含附件条**(#5269)。附件条挂在卡片外面(见 render),所以夹住长消息
   * 的那个上限只该量正文:附件不该把正文挤进折叠态,也不该被折叠遮住。
   */
  const fullContentH = createMemo(() => {
    const ctx = mCtx();
    const v = vars();
    if (!ctx) return v.collapsedMaxH;
    const innerW = userInnerWidth(availableWidth(), v);
    const bodies = sent();
    if (bodies) return bodies.height + replyMarkRoom([], ctx.replyMarkInBubble).extra + 2 * v.userCardPadY + 2 * v.cardBorder;
    const { blocks, extra } = markRoom(ctx);
    // 还在流、一个字没到:先占一行的气泡;收口了还没正文(只有附件)就没有气泡。
    const notes = annotations()?.height ?? 0;
    if (blocks.length === 0 && !notes) return props.data.streaming ? ctx.theme.fonts.body.lineHeight + extra + 2 * v.userCardPadY + 2 * v.cardBorder : 0;
    const innerCtx = { ...ctx, width: innerW };
    const s = layoutBlockStack(blocks, innerCtx, { isCollapsed: ctx.isCollapsed });
    return notes + (notes && s.height ? CITATION_GAP : 0) + s.height + extra + 2 * v.userCardPadY + 2 * v.cardBorder;
  });
  const plainText = () => {
    const ctx = mCtx();
    if (!ctx) return props.data.text;
    return parse(ctx).map(blockPlainText).join('\n\n');
  };
  return { streamAnimation, bodies, sent, stack, annotations, fullContentH, plainText };
}

function useUserMessageDimensions(
  props: UserMessageCardProps,
  { mCtx, layout, vars, availableWidth, innerWidth }: ReturnType<typeof useUserMessageGeometry>,
  { stack, sent, annotations, fullContentH }: ReturnType<typeof useUserMessageContent>,
  { edit }: ReturnType<typeof useUserMessageEditor>,
) {
  const destination = () => props.conversation && props.ctx.measureCtx ? conversationDestinationLayout(props.data, props.ctx.measureCtx(), innerWidth()) : null;
  const attachmentGap = () => messageAttachmentGap(vars(), layout(), fullContentH() > 0 || !!edit());

  /**
   * 附件条的高度 —— 与 measure 调的是同一个函数(`message.def`),❌ 不各算一遍。
   * 它挂在卡片**外面**,所以宽度按卡片外宽算,不吃卡片的内距。
   */
  const attachStripH = createMemo(() =>
    attachStripHeight(props.data.attachments, availableWidth(), { attachGap: attachmentGap() })
  );

  /**
   * Painted width. `classic`: the row width (card spans the column). `base`:
   * hug the widest measured line, capped by the gutter-reduced width.
   * Height is independent of this — see userPillWidth.
   *
   * ⚠️ 从前「有附件就放弃 hug」——那时附件条长在卡片里,得占满内宽才排得开。现在它挂在
   * 卡片外面,卡片又只包正文,于是照常 hug(#5269)。
   */
  const paintedWidth = createMemo(() => {
    const available = availableWidth();
    if (!isDoubleColumnLayout(layout())) return available;
    const s = stack() ?? sent();
    const notes = annotations();
    return userPillWidth(available, s || notes ? Math.max(s?.width ?? 0, notes?.width ?? 0, destination()?.width ?? 0) : null, vars(), layout());
  });

  const isExpanded = () => mCtx()?.expandedId === props.data.id;
  const maxH = () => (isExpanded() ? vars().expandedMaxH : vars().collapsedMaxH);
  const clampedH = () => Math.min(fullContentH(), maxH());
  const isOverflowing = () => fullContentH() > maxH();
  const canCollapse = () => Boolean(props.conversation && mCtx() && conversationCanCollapse(props.data, mCtx()!));

  // Track the animated clip edge during expand/collapse tween so the bottom
  // border and rounded corners are never hidden by the UnitRow overflow clip.
  const cardH = clipTrackedHeight(props.ctx, clampedH);
  const styleVars = () => ({
    userCardPadX: vars().userCardPadX,
    userCardPadY: vars().userCardPadY,
    cardBorder: vars().cardBorder,
    attachGap: attachmentGap(),
  });
  return { destination, attachStripH, paintedWidth, isExpanded, isOverflowing, canCollapse, cardH, styleVars };
}

function useUserMessageCard(props: UserMessageCardProps) {
  const translate = useChatTranslator();
  const commands = useCommands();
  const turn = useUserMessageTurn(props, commands);
  const geometry = useUserMessageGeometry(props);
  const content = useUserMessageContent(props, geometry);
  /** Whether the bubble is drawn, including while the row waits for its first measurement. */
  const hasBubble = () => Boolean(!geometry.mCtx() || content.stack() || content.sent() || content.annotations() || props.data.streaming);
  const refs = useUserMessageTextMount(props, commands, hasBubble);
  const editor = useUserMessageEditor(props, commands, geometry);
  const dimensions = useUserMessageDimensions(props, geometry, content, editor);
  return { ...refs, ...turn, ...geometry, ...content, ...editor, ...dimensions, commands, translate, hasBubble };
}

type UserMessageViewProps = {
  message: UserMessageCardProps;
  state: ReturnType<typeof useUserMessageCard>;
};

export function UserMessageCard(props: UserMessageCardProps) {
  const state = useUserMessageCard(props);
  const { layout, availableWidth, styleVars, attachStripH, paintedWidth, cardH, edit, editorMetrics } = state;

  return (
    <div
      data-conversation-body={props.conversation ? props.data.role : undefined}
      class={userMessageRoot}
      style={{
        position: 'relative',
        ...assignInlineVars(cardVars, pxTokens(styleVars())),
        // `base`:整条右对齐到与气泡同一条边(owner 给的参考是 Kimi 那个形状)。
        ...(isDoubleColumnLayout(layout())
          ? { width: `${availableWidth()}px`, 'margin-left': props.conversation && props.data.role === 'assistant' ? '0' : 'auto' }
          : {}),
      }}
    >
      <UserMessageAttachments message={props} state={state} />
      <Show when={edit()} fallback={<UserMessageReadView message={props} state={state} />}>
        {(editing) => <UserMessageEditor edit={editing()} height={editorMetrics().height} textHeight={editorMetrics().textHeight} />}
      </Show>
      <InputSendStatus item={props.data} right={isDoubleColumnLayout(layout()) ? paintedWidth() + 6 : 0}
        top={attachStripH() + (isDoubleColumnLayout(layout()) ? Math.max(0, cardH() - 15) : cardH() + 2)} />
    </div>
  );
}

function UserMessageAttachments(view: UserMessageViewProps) {
  const props = view.message;
  const { setStripRoot, attachStripH, layout, availableWidth } = view.state;
  return (
    <Show when={props.data.attachments?.length}>
      {/* 附件**贴在消息上面**,不在气泡里(#5269,owner 2026-09-10 给的参考是 Kimi 那个形状:
          附件卡浮在气泡外、上方,气泡只包文字)——从前它长在卡片里,于是卡片被撑成一大块灰。 */}
      <div
        ref={setStripRoot}
        class={`${attachmentStrip} gg-file-rows`}
        style={{
          ...fileRowStyle(),
          height: `${attachStripH()}px`,
          // `base`:整条右对齐到与气泡同一条边。
          ...(isDoubleColumnLayout(layout()) ? { 'justify-content': props.conversation && props.data.role === 'assistant' ? 'flex-start' : 'flex-end' } : {}),
        }}
      >
        <For each={props.data.attachments}>
          {(att) => <AttachmentChip attachment={att} itemId={props.data.id} available={availableWidth()} />}
        </For>
      </div>
    </Show>
  );
}

function UserMessageReadView(props: UserMessageViewProps) {
  const state = props.state;
  return (
    <>
      {/* A message with only attachments has no empty text bubble. */}
      <Show when={state.hasBubble()}>
        <UserMessageBubble message={props.message} state={state} />
      </Show>
      <UserMessageTail message={props.message} state={state} />
    </>
  );
}

function userBubbleStyle(view: UserMessageViewProps): JSX.CSSProperties {
  const props = view.message;
  const { styleVars, cardH, destination, layout, paintedWidth, isExpanded, isOverflowing } = view.state;
  return {
    ...assignInlineVars(cardVars, pxTokens(styleVars())),
    height: `${cardH() + (destination()?.height ?? 0)}px`,
    // 对话布局里人那一侧的字色由 conversation-message.css 给(跟着气泡底色反色),这里只管 agent 那一侧。
    ...(props.conversation && props.data.role !== 'assistant' ? {} : assignInlineVars({ [themeVars.fgBody]: props.conversation ? themeVars.fg : themeVars.bubbleUserFg, [themeVars.link]: props.conversation ? themeVars.fg : themeVars.bubbleUserFg })),
    // `base` pill: explicit hug width + right alignment. Left as-is in
    // classic so the card keeps spanning the column (no inline width).
    ...(isDoubleColumnLayout(layout())
      ? { width: `${paintedWidth()}px`, 'margin-left': props.conversation && props.data.role === 'assistant' ? '0' : 'auto' }
      : {}),
    // Force overflow:hidden while the UnitRow tween is in flight to avoid
    // a transient scrollbar mid-animation; restore auto only when expanded
    // at rest (so the user can scroll long messages).
    'overflow-y': isCardAnimating(props.ctx) || !isExpanded() ? 'hidden' : 'auto',
    cursor: !isExpanded() && isOverflowing() ? 'pointer' : 'default',
  };
}

function UserMessageBubble(cardProps: UserMessageViewProps) {
  const props = cardProps.message;
  const {
    setMenuRoot, setTextRoot, isExpanded, isOverflowing, isGenerating, plainText, destination, cardH,
    vars, streamAnimation, stack, bodies, sent, annotations, mCtx, innerWidth, showStop, commands, translate,
  } = cardProps.state;
  return (
    <div
      ref={setMenuRoot}
      data-user-card={props.data.id}
      {...rvAttributes(saidMarker(props.data))}
      data-conversation-bubble-key={props.conversation ? conversationBubbleKey(props.data) : undefined}
      data-user-card-expandable={props.conversation && !isExpanded() && isOverflowing() ? 'true' : undefined}
      class={`${card({ state: isOverflowing() && !isExpanded() ? 'overflowing' : 'static', current: isGenerating() })} ${userCardGroup}`}
      style={userBubbleStyle(cardProps)}
    >
      <div class={srOnly} role="note" aria-label={plainText()} />
      <div ref={setTextRoot} data-conversation-text={props.conversation ? props.data.id : undefined}
        style={destination() ? { height: `${Math.max(0, cardH() - 2 * vars().userCardPadY - 2 * vars().cardBorder)}px`, overflow: 'hidden' } : undefined}>
        <Show when={annotations()}>{notes => <div style={{ 'margin-bottom': stack() ? `${CITATION_GAP}px` : undefined }}>
          <MessageAnnotations annotations={props.data.annotations!} layout={notes()} />
        </div>}</Show>
        <StreamContext.Provider value={props.data.streaming ? streamAnimation : null}>
          <Show when={stack()}>{(s) => <BlockStackView node={s()} />}</Show>
        </StreamContext.Provider>
        <Show when={sent() ? bodies() : null}>{messages =>
          <SentMessageBodies messages={messages()} ctx={mCtx} width={innerWidth()} />}</Show>
      </div>
      <Show when={!isExpanded() && isOverflowing()}>
        <div class={cardFadeOverlay} style={destination() ? { bottom: `${destination()!.height + vars().userCardPadY}px` } : undefined} />
      </Show>
      {/* The reply mark in the bubble's bottom-right corner, on the room its last line keeps (a chat bubble's place for it). */}
      <Show when={props.bubbleReference}>{reference =>
        <span data-bubble-reply-mark style={{ position: 'absolute', right: `${vars().userCardPadX}px`, display: 'inline-flex',
          bottom: `${vars().userCardPadY + (destination()?.height ?? 0)}px`, height: `${mCtx()!.theme.fonts.body.lineHeight}px`, 'align-items': 'center' }}>
          {reference()()}
        </span>}</Show>
      <Show when={destination()}>{target => <ConversationDestination text={target().text} width={target().width} />}</Show>
      <Show when={showStop()}>
        <button
          type="button"
          class={stopButtonOverlay}
          aria-label={translate('transcript.stopGenerating')}
          onClick={(e) => {
            e.stopPropagation();
            commands().onStop?.({ itemId: props.data.id });
          }}
        >
          <IconStop />
        </button>
      </Show>
    </div>
  );
}

function UserMessageTail(view: UserMessageViewProps) {
  const props = view.message;
  const { stack, destination, isOverflowing, isExpanded, canCollapse, layout, isGenerating, translate } = view.state;
  return (
    <>
      <Show when={!stack() && !props.data.streaming && Boolean(props.data.attachments?.length) && destination()}>{target =>
        <div data-attachment-destination style={{ display: 'flex', 'justify-content': props.data.role === 'assistant' ? 'flex-start' : 'flex-end' }}>
          <ConversationDestination text={target().text} width={target().width} />
        </div>
      }</Show>
      {/* 对话布局里气泡折着:气泡下面单起一行「展开全文」,再下面才是时间那一行(owner 定稿 0 号图)。点了和点气泡一样展开(ChatRoot 认 `data-expand-user-card`)。 */}
      <Show when={props.conversation && isOverflowing() && !isExpanded()}>
        <div class={userMessageExpandRow} style={{ height: `${CONVERSATION_EXPAND_H}px` }}>
          <button type="button" class={userMessageExpand} data-expand-user-card={props.data.id}
            data-conversation-bubble-key={conversationBubbleKey(props.data)}>{translate('transcript.showFullText')}</button>
        </div>
      </Show>
      <Show when={!props.conversation || conversationTailLane(props.data, canCollapse()) !== 'none'}>
        <UserMessageActions itemId={props.data.id} text={props.data.text} at={props.data.at}
          gap={actionGap(layout())}
          collapse={canCollapse() ? { bubbleKey: conversationBubbleKey(props.data), anchorId: props.data.id } : undefined}
          generating={isGenerating()} readOnly={Boolean(props.data.guguDelivery) || (props.conversation && props.data.role === 'assistant')} vars={props.vars} />
      </Show>
    </>
  );
}

type AttachmentChipProps = { attachment: ChatAttachment; itemId: string; available: number };

function openAttachment(
  props: AttachmentChipProps,
  commands: ReturnType<typeof useCommands>,
  isImage: () => boolean,
  dataUrl: () => string | undefined,
  e: MouseEvent & { currentTarget: HTMLButtonElement },
  onPreview?: (url: string) => void,
) {
  e.stopPropagation();
  // A file opens where its link says; a picture opens in the viewer at once, out of the thumbnail drawn here.
  if (props.attachment.href && !isImage()) {
    commands().onOpenLink?.(props.attachment.href);
    return;
  }
  commands().onViewAttachment?.({
    attachment: { ...props.attachment, ...(dataUrl() ? { dataUrl: dataUrl() } : {}) },
    itemId: props.itemId,
    source: 'user-message',
    thumb: e.currentTarget.querySelector('img') ?? undefined,
    ...(onPreview ? { onPreview } : {}),
  });
}

/**
 * 一枚附件 = 一条文件行(`@gugu/session-shared/file-row`):文件是图标 + 名字 + 扩展名;图片是一张图,
 * 像群聊气泡那样按原图比例画(框是 `fileRowBox`,量高读的同一个),不知道宽高的图完整放进定高的框。
 * 点开是同一个回调,宿主按 kind 分岔(图 → 看图、文件 → 用它该用的方式打开)。
 */
function AttachmentChip(props: AttachmentChipProps) {
  const commands = useCommands();
  const translate = useChatTranslator();
  const isImage = () => props.attachment.kind !== 'file';
  const box = () => fileRowBox({ kind: 'image', size: props.attachment.imageDimensions }, props.available);
  const held = () => (isImage() && !props.attachment.dataUrl ? commands().heldAttachment?.(props.attachment) ?? null : null);
  const [resolvedDataUrl, { mutate }] = createResource(
    () => (!isImage() || props.attachment.dataUrl || held() ? null : props.attachment.id),
    async () => commands().resolveAttachment?.(props.attachment) ?? null
  );
  const dataUrl = () => props.attachment.dataUrl ?? held() ?? resolvedDataUrl() ?? undefined;
  // 第二行只写扩展名(CSV、MD),没有扩展名就不画;类型文案归群聊卡片那套,❌ 这里再抄一份。
  const extension = () => /\.([^./]+)$/.exec(props.attachment.name)?.[1].toUpperCase();

  return (
    <button
      type="button"
      data-attachment-chip
      data-message-file={props.attachment.id}
      data-kind={isImage() ? 'image' : 'file'}
      data-fit={isImage() && !props.attachment.imageDimensions ? 'contain' : undefined}
      class="gg-file-row"
      style={isImage() ? { width: `${box().width}px`, height: `${box().height}px` } : undefined}
      // 名字长了会截断,全名放这儿。
      title={props.attachment.name}
      // 附件名是原始数据(用户自己的文件名),只被这句话包住,❌ 不进 catalog。
      aria-label={translate(
        isImage() ? 'transcript.viewImage' : 'transcript.viewAttachment',
        { name: props.attachment.name }
      )}
      onClick={(e) => {
        const button = e.currentTarget, id = props.attachment.id;
        const restore = (url: string) => { if (button.isConnected && props.attachment.id === id) mutate(url); };
        openAttachment(props, commands, isImage, dataUrl, e, isImage() && !dataUrl() ? restore : undefined);
      }}
    >
      <Show
        when={isImage() && dataUrl()}
        fallback={<>
          {/* 图片读不回来时给「图裂了」那个字形,❌ 不要跟文件用同一个 —— 那会把
              「这张图没读到」说成「这是个文件」。还在读的图只是空框:读着 ≠ 读不回来。 */}
          <Show when={!(isImage() && resolvedDataUrl.loading)}>
            <span class="gg-file-row-icon">
              <FileMark name={props.attachment.name} off={isImage()} />
            </span>
          </Show>
          <Show when={!isImage()}>
            <span class="gg-file-row-text">
              <span class="gg-file-row-name">{props.attachment.name}</span>
              <Show when={extension()}>{extension => <span class="gg-file-row-detail">{extension()}</span>}</Show>
            </span>
          </Show>
        </>}
      >
        {(src) => <img src={src()} alt="" />}
      </Show>
    </button>
  );
}
