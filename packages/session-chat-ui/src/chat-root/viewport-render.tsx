/** @jsxImportSource solid-js */
import { For, Show, createMemo, onCleanup } from 'solid-js';
import type { ChatRootProps, ComposerPlacement } from '../ChatRoot';
import type { ChatContext } from '../chat-context';
import {
  canvas, composerSlotAnimatingClass, composerSlotCenteredClass, composerSlotClass,
  composerSlotInnerCenteredClass, composerSlotInnerClass, contentOverlaySlotClass, heroSlotClass,
  heroSlotHiddenClass, heroSlotVisibleClass, outerClip, scrollContainer, scrollContainerEmbedded,
  unitRowWrapper, widthProbeClass, olderPageLoading, olderPageLoadingDot,
} from '../chat-root.css';
import type { ChatCommands } from '../commands';
import { CachesContext } from '../components/contexts/CachesContext';
import { CommandsContext } from '../components/contexts/CommandsContext';
import { DebugContext } from '../components/contexts/debug-context';
import { ThemeContext } from '../components/contexts/ThemeContext';
import { TurnStateContext, type TurnState } from '../components/contexts/TurnStateContext';
import { UnitRow } from '../components/engine/UnitRow';
import type { ChatCaches } from '../core/caches';
import type { ThemeVarKey } from '../core/config';
import type { MeasureCtx } from '../core/define';
import type { Virtualizer } from '../core/virtualizer';
import { AppNameProvider } from '../lib/app-name';
import { ChatNameProvider } from '../lib/chat-name';
import { SelfIdentityProvider } from '../lib/self-identity';
import { SenderAvatarProvider } from '../lib/sender-avatar';
import { ChatTranslationProvider } from '../localization';
import type { ChatState } from '../state/chat-state';
import type { UnitsView } from '../state/flatten';
import { vars } from '../styles/theme.css';

/** Set the CSS-variable bundle once. Layout updates travel through the theme accessor. */
export function viewportThemeStyle(context: ChatContext): Record<string, string> {
  const variables = context.theme.themeVars;
  const style: Record<string, string> = {};
  for (const key of Object.keys(variables) as ThemeVarKey[]) {
    const ref = String(vars[key as keyof typeof vars]);
    style[ref.startsWith('var(') ? ref.slice(4, -1) : ref] = variables[key];
  }
  return style;
}

type RowProps = Parameters<typeof UnitRow>[0];
type ViewportRows = {
  units: () => UnitsView;
  activeTurnItemIds: () => Set<string>;
  rowEls: Map<number, HTMLDivElement>;
  placeRow: (el: HTMLElement, index: number, top: number) => void;
  virt: Virtualizer;
  padTop: () => number;
  appliedTop: Map<number, string>;
  containerWidth: () => number;
  theme: () => ChatContext['theme'];
  viewState: () => ChatState['viewState'];
  onHeightChanged: RowProps['onHeightChanged'];
  tweenRegistry: NonNullable<RowProps['tweenRegistry']>;
  releaseActivityTween: NonNullable<RowProps['onActivityTweenReleased']>;
  caches: () => ChatCaches;
  measureEpoch: () => number;
  expandedUserId: () => string | null;
  editingMessage: () => MeasureCtx['editingMessage'];
  bodySizeOf: NonNullable<MeasureCtx['bodySize']>;
  finalReplyId: () => string | null;
  latestConversationMessageId: () => string | null;
  hoveredUtterance: () => string | undefined;
  backgroundAttachment: () => MeasureCtx['background'];
};

type ViewportRender = ViewportRows & TurnState & {
  props: Pick<ChatRootProps, 'context' | 'composer' | 'embedded' | 'class' | 'contentOverlay'>;
  state: () => ChatState;
  debugValue: () => boolean;
  commands: () => ChatCommands;
  contentClass: () => string;
  contentH: () => number;
  scrollElStyle: Record<string, string>;
  visible: () => number[];
  olderPageLoadingFor: () => ChatState | null;
  setHoveredUtterance: (utterance: string | undefined) => void;
  utteranceAt: (target: EventTarget | null) => string | undefined;
  composerAnimating: () => boolean;
  effectiveComposerPlacement: () => ComposerPlacement;
  refs: {
    outerEl: (el: HTMLDivElement) => void;
    scrollEl: (el: HTMLDivElement) => void;
    widthProbeEl: (el: HTMLDivElement) => void;
    canvasEl: (el: HTMLDivElement) => void;
    contentOverlaySlotEl: (el: HTMLElement) => void;
    composerSlotLayerEl: (el: HTMLDivElement) => void;
    heroSlotEl: (el: HTMLElement) => void;
    composerSlotEl: (el: HTMLElement) => void;
  };
};

function transcriptScrollClass(props: ViewportRender['props']): string {
  return `${scrollContainer}${props.embedded ? ` ${scrollContainerEmbedded}` : ''}${props.class ? ` ${props.class}` : ''}`;
}

function composerLayerClass(placement: ComposerPlacement, animating: boolean): string {
  return `${placement === 'center' ? composerSlotCenteredClass : composerSlotClass}${animating ? ` ${composerSlotAnimatingClass}` : ''}`;
}

function renderViewportRow(unitIndex: number, input: ViewportRows) {
  const { units, activeTurnItemIds, rowEls, placeRow, virt, padTop, appliedTop, containerWidth, theme, viewState,
    onHeightChanged, tweenRegistry, releaseActivityTween, caches, measureEpoch, expandedUserId, editingMessage,
    bodySizeOf, finalReplyId, latestConversationMessageId, hoveredUtterance, backgroundAttachment } = input;
  const u = createMemo(() => units().at(unitIndex));
  const isActiveTurn = () => {
    const unit = u();
    return unit ? activeTurnItemIds().has(unit.itemId) : false;
  };

  return (
    <Show when={u()}>
      <div
        class={unitRowWrapper}
        ref={(el) => {
          rowEls.set(unitIndex, el);
          // Seed the placement; commit() reconciles on each frame.
          placeRow(el, unitIndex, virt.top(unitIndex) + padTop());
          onCleanup(() => {
            rowEls.delete(unitIndex);
            appliedTop.delete(unitIndex);
          });
        }}
        data-index={String(unitIndex)}
      >
        <UnitRow
          unit={u()!}
          index={unitIndex}
          rowWidth={containerWidth()}
          theme={theme()}
          viewState={viewState()}
          virt={virt}
          onHeightChanged={onHeightChanged}
          tweenRegistry={tweenRegistry}
          onActivityTweenReleased={releaseActivityTween}
          isActiveTurn={isActiveTurn()}
          caches={caches()}
          measureEpoch={measureEpoch()}
          expandedId={expandedUserId()}
          editingMessage={editingMessage()}
          bodySize={bodySizeOf}
          finalReplyId={finalReplyId()}
          latestConversationMessageId={latestConversationMessageId()}
          utteranceHovered={u()?.kind === 'turn-completion' && !!u()?.conversationUtterance
            && hoveredUtterance() === u()?.conversationUtterance}
          background={backgroundAttachment()}
        />
      </div>
    </Show>
  );
}

export function renderViewport(input: ViewportRender) {
  const { props, refs, state, debugValue, theme, caches, commands, currentMessageId, turnStatus, setHoveredUtterance,
    utteranceAt, scrollElStyle, contentClass, contentH, olderPageLoadingFor, padTop, visible, effectiveComposerPlacement,
    composerAnimating } = input;
  return (
    <ChatTranslationProvider value={props.context}>
      <SelfIdentityProvider value={props.context.selfIdentity}>
      <SenderAvatarProvider value={props.context.senderAvatar}>
      <AppNameProvider value={props.context.appName}>
      <ChatNameProvider value={props.context.chatName}>
      <DebugContext.Provider value={debugValue}>
        <ThemeContext.Provider value={theme}>
        <CachesContext.Provider value={caches()}>
          <CommandsContext.Provider value={commands}>
            <TurnStateContext.Provider value={{ currentMessageId, turnStatus }}>
              <div
                ref={(el) => {
                  refs.outerEl(el);
                }}
                data-chat-root
                data-chat-layout={theme().layout.preset}
                data-agent-conversation={theme().layout.agentConversation ? 'true' : undefined}
                onMouseOver={event => setHoveredUtterance(utteranceAt(event.target))}
                onMouseOut={event => setHoveredUtterance(utteranceAt(event.relatedTarget))}
                class={outerClip}
                style={scrollElStyle}
              >
                <div
                  ref={(el) => {
                    refs.scrollEl(el);
                  }}
                  data-chat-scroll
                  class={transcriptScrollClass(props)}
                >
                  {/* Zero-height probe: same max-width cap as rows; the width
                      ResizeObserver targets this to isolate layout-width changes
                      from canvas height mutations (streaming / tween updates). */}
                  <div
                    ref={(el) => {
                      refs.widthProbeEl(el);
                    }}
                    data-chat-width-probe
                    aria-hidden="true"
                    class={`${widthProbeClass} ${contentClass()}`}
                  />
                  <div
                    ref={(el) => {
                      refs.canvasEl(el);
                      el.style.height = `${contentH()}px`;
                    }}
                    data-chat-canvas
                    class={`${canvas} ${contentClass()}`}
                  >
                    <Show when={olderPageLoadingFor() === state()}>
                      <div
                        data-older-page-loading
                        role="status"
                        aria-label={props.context.translate('transcript.loadingOlder')}
                        class={olderPageLoading}
                        style={{ top: `${Math.max(0, padTop() - 18)}px` }}
                      >
                        <span class={olderPageLoadingDot} /><span class={olderPageLoadingDot} /><span class={olderPageLoadingDot} />
                      </div>
                    </Show>
                    <For each={visible()}>
                      {(unitIndex) => renderViewportRow(unitIndex, input)}
                    </For>
                  </div>
                </div>
                {/* Content overlay slot: absolute cover above transcript/scroll,
                    below the composer (z-index 15). Hosts portal loading/empty/
                    disabled states into this element. */}
                <Show when={props.contentOverlay}>
                  <div
                    ref={(el) => {
                      refs.contentOverlaySlotEl(el);
                    }}
                    class={contentOverlaySlotClass}
                  />
                </Show>
                {/* Composer slot: full-width positioning layer; the inner
                    centered div is what the host portals its React composer
                    into, and what the ResizeObserver measures for padBottom. */}
                <Show when={props.composer === 'slot'}>
                  <div
                    ref={(el) => {
                      refs.composerSlotLayerEl(el);
                    }}
                    data-chat-composer-placement={effectiveComposerPlacement()}
                    class={composerLayerClass(effectiveComposerPlacement(), composerAnimating())}
                  >
                    <div
                      ref={(el) => {
                        refs.heroSlotEl(el);
                      }}
                      class={`${heroSlotClass} ${effectiveComposerPlacement() === 'center' ? heroSlotVisibleClass : heroSlotHiddenClass}`}
                    />
                    <div
                      ref={(el) => {
                        refs.composerSlotEl(el);
                      }}
                      class={`${composerSlotInnerClass}${effectiveComposerPlacement() === 'center' ? ` ${composerSlotInnerCenteredClass}` : ''}`}
                    />
                  </div>
                </Show>
              </div>
            </TurnStateContext.Provider>
          </CommandsContext.Provider>
        </CachesContext.Provider>
        </ThemeContext.Provider>
      </DebugContext.Provider>
      </ChatNameProvider>
      </AppNameProvider>
      </SenderAvatarProvider>
      </SelfIdentityProvider>
    </ChatTranslationProvider>
  );
}
