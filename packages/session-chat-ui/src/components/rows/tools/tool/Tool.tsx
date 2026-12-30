/** @jsxImportSource solid-js */
/**
 * Tool — single-row renderer for generic ChatToolCall items, with a collapsible
 * request / result payload panel.
 *
 * Used as the desktop fallback for ACP tool kinds without a dedicated renderer
 * (search, fetch, mcp, other). Layout:
 *
 *   › Search  measure contract (4 matches)              ✓   ← header, rowH tall
 *     → {"pattern":"measure contract"}                      ← request section
 *     ← 4 matches in 3 files                                ← result section
 *
 * A failed call is announced by the mark alone until the row is opened; the
 * reason then leads the panel — see tool.layout for why that text is the result
 * field re-slotted rather than a channel of its own, and why it waits for a
 * click (owner, 2026-09-04):
 *
 *     › Fetch  https://example.invalid/ref              ⚠   ← closed: mark only
 *     ⌄ Fetch  https://example.invalid/ref              ⚠
 *       ! getaddrinfo ENOTFOUND example.invalid             ← failure section
 *
 * The anatomy is ported from upstream assistant-ui `elements-tool-call`
 * (chevron · shimmering active label · query · completion tick · request/result
 * panel) and re-expressed in Solid: the upstream component is React and its
 * Collapsible is a Base UI panel, neither of which the transcript can host. What
 * carries over verbatim is the `data-slot` vocabulary, so the same names are
 * addressable on both faces.
 *
 * Rows whose provider reported no payload stay exactly as they were — no
 * chevron, no toggle, no panel — because a disclosure control that reveals
 * nothing is a promise the row cannot keep.
 *
 * The label takes the still running ink (runningText) while status === 'running'.
 *
 * Outer geometry (height, padding) is applied by tool.def.tsx Render; this
 * component only describes inner content.
 */

import { srOnly } from '../../message/message.css';
import { runningText } from '@session-chat/styles/effects.css';
import { IconError } from '@session-chat/components/primitives/icons';
import { applySoftWraps } from '@session-chat/core/measure/soft-wrap';
import { For, Show } from 'solid-js';
import { useChatTranslator } from '@session-chat/localization';
import type { ChatToolCall } from '@session-chat/model';
import { activateToolRow } from '@session-chat/lib/tool-activation';
import { chevron, chevronExpanded } from '@session-chat/components/primitives/collapse-header.css';
import type { ToolPayloadGeometry } from './tool.layout';
import {
  toolChevronSlot,
  toolErrorIcon,
  toolPanel,
  toolName,
  toolPayloadError,
  toolPayloadLine,
  toolPayloadRequest,
  toolPayloadResult,
  toolPayloadSection,
  toolRow,
  toolRowCollapsible,
  toolSummary,
} from './tool.css';

type ToolProps = {
  item: ChatToolCall & { summaryOnly?: boolean };
  summary?: string;
  /** True when the row has a payload and is therefore a disclosure control. */
  collapsible: boolean;
  expanded: boolean;
  /** Panel geometry for the current width; null while collapsed or empty. */
  payload: ToolPayloadGeometry | null;
  codeLineH: number;
  panelPad?: number;
};

/** A capped section fades at the edge that hides lines. */
function edges(el: HTMLElement) {
  const top = el.scrollTop > 1, bottom = el.scrollHeight - el.scrollTop - el.clientHeight > 1;
  el.style.maskImage = top || bottom ? `linear-gradient(to bottom, ${top ? 'transparent, black 24px' : 'black'}, ${bottom ? 'black calc(100% - 24px), transparent' : 'black'})` : '';
}

export function ToolPayloadPanel(props: { payload: ToolPayloadGeometry; codeLineH: number }) {
  return (
    <For each={props.payload.sections}>
      {(section) => (
        <div
          class={toolPayloadSection}
          data-slot={`tool-call-${section.slot}`}
          ref={el => { if (section.contentH > section.sectionH) queueMicrotask(() => { if (section.slot === 'error') el.scrollTop = el.scrollHeight; edges(el); }); }}
          onScroll={event => edges(event.currentTarget)}
          style={{
            height: `${section.sectionH}px`,
            'margin-top': section.gapBefore ? `${section.gapBefore}px` : undefined,
            'overflow-y': section.contentH > section.sectionH ? 'auto' : 'hidden',
          }}
        >
          <For each={section.lines}>
            {(line) => (
              <div
                class={toolPayloadLine}
                classList={{
                  [toolPayloadRequest]: section.slot === 'request',
                  [toolPayloadResult]: section.slot === 'result',
                  [toolPayloadError]: section.slot === 'error',
                }}
                style={{
                  height: `${line.visualLineCount * props.codeLineH}px`,
                  'line-height': `${props.codeLineH}px`,
                }}
              >
                {applySoftWraps(line.text, line.softWrapOffsets)}
              </div>
            )}
          </For>
        </div>
      )}
    </For>
  );
}

export function Tool(props: ToolProps) {
  const translate = useChatTranslator();
  const isRunning = () => props.item.status === 'running' && !props.item.awaitingPermission;

  return (
    <>
      <div
        class={toolRow}
        classList={{ [toolRowCollapsible]: props.collapsible }}
        data-slot="tool-call-trigger"
        onClick={event => activateToolRow(event, props.item.toolNames)}
        // Only payload-bearing rows are wired to the ChatRoot click delegation,
        // so a plain row cannot toggle a collapse state nothing would read.
        // Written as three attributes rather than one conditional spread: each
        // gets its own reactive binding this way, and `aria-expanded` has to
        // track every toggle — a spread evaluated once would freeze it at
        // whatever the row mounted as.
        data-collapse-id={props.collapsible ? props.item.id : undefined}
        role={props.collapsible ? 'button' : undefined}
        aria-expanded={props.collapsible ? (props.expanded ? 'true' : 'false') : undefined}
      >
        {/* The same chevron CollapseHeader draws, so a tool row and a thinking
            or execute header open with one motion rather than two near-misses. */}
        <Show when={props.collapsible}>
          <span class={toolChevronSlot} aria-hidden="true">
            <span class={chevron} classList={{ [chevronExpanded]: props.expanded }}>
              ›
            </span>
          </span>
        </Show>
        <span class={props.item.summaryOnly && props.summary?.trim() ? srOnly : toolName} classList={{ [runningText]: isRunning() }}>
          {props.item.name}
        </span>
        <Show when={props.summary}>
          <span class={toolSummary} data-slot="tool-call-query">
            {props.summary}
          </span>
        </Show>
        {/* 右侧这一格只在出错时显示记号。
            「做完了」不画记号（#4981，owner 2026-09-05 拍板去掉绿勾）——
            上游两个 element 在这一格上说的不是一件事：`elements-tool-call` 是
            「a checkmark once it settles」，而 `elements-tool-timeline` 每一步只有
            icon + verb + chip、**没有对勾**，靠「只有最后一步在 streaming 时微光，
            其余读作已完成」表达状态。gugu 的工具行两个身份都当：单独一行时是
            tool-call，折进「过程」里时是 timeline 的一步 —— 只能取一个，取 timeline。
            一屏十几个一模一样的绿勾信息量是零，还把真正要找的那个红记号淹了。
            ⇒「做完了」由名字回到常态墨色表达（`toolName` 上的 runningText）。 */}
        <Show when={props.item.status === 'error'}>
              {/* No `title`. The reason now has a measured section of its own,
                  and a native tooltip is the one thing on this row the theme
                  cannot touch — no token, no font, no radius — in a transcript
                  where everything else was drawn on purpose. It also required a
                  pointer to hover, so on a touch viewport it said nothing at
                  all; and what it said on desktop was `transcript.failed`, a
                  constant, because no ACP producer ever fills `error`. Dropping
                  it costs a reading that carried no information. The accessible
                  name stays: that one is read out, not hovered. */}
              <span
                class={toolErrorIcon}
                data-slot="tool-call-error-mark"
                aria-label={translate('transcript.error')}
              >
                <IconError />
              </span>
            </Show>
      </div>
      <Show when={props.payload}>
        {(payload) => <Show when={props.panelPad} fallback={<ToolPayloadPanel payload={payload()} codeLineH={props.codeLineH} />}>
          <div class={toolPanel} style={{ padding: `${props.panelPad}px` }}><ToolPayloadPanel payload={payload()} codeLineH={props.codeLineH} /></div>
        </Show>}
      </Show>
    </>
  );
}

