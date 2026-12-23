/** @jsxImportSource solid-js */
import { Show } from 'solid-js';
import type { MeasureCtx } from '@session-chat/core/define';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { IconChevronDown, IconChevronRight, IconCopy } from '@session-chat/components/primitives/icons';
import { useChatTranslator } from '@session-chat/localization';
import type { OpenedOutput } from '@session-chat/model';
import { readableLabel } from '../readable-label';
import { actionButton, chevron, modeButton, modeLabel } from './file-change-summary.css';

export const FILE_CHANGE_ROW_HEIGHT = 72;

/**
 * The width the row's end takes: 「Open with ▾」 where the host has that menu (only ▾ when narrow), the host's one action
 * where its menu would hold only that (its words, narrow too), else the › of an openable row.
 */
export function outputControlWidth(output: OpenedOutput, ctx: MeasureCtx, canOpen: boolean): number {
  const commands = ctx.commands;
  const mode = canOpen && commands?.onOutputMenu ? commands.outputOpenMode?.(output) : null;
  if (!mode) return canOpen ? 16 : 0;
  const narrow = ctx.width - 26 <= 260;
  if (mode.menu && narrow) return 26;
  const label = readableLabel(mode.label, ctx, ctx.width, 14, 20).width;
  // Padding and border: a menu's 10 + 6 + 2 and its ▾ (2 + 12); one action's 10 + 10 + 2, narrow 6 + 6 + 2.
  return label + (mode.menu ? 32 : narrow ? 14 : 22);
}

/**
 * The row's end, wherever a file's row is drawn (an output card, the Edited card): its 「Open with ▾」, which opens the
 * host's menu and never counts as a click on the row; where that menu would hold one action, that action itself
 * (「Copy path」, done on click: a menu of one is not a choice); else the › of a row that opens. `small` has room for a mark
 * only: that one action, always a copy, is its icon.
 */
export function OutputRowEnd(props: { output: OpenedOutput; itemId: string; name: string; canOpen: boolean; small?: boolean }) {
  const translate = useChatTranslator();
  const commands = useCommands();
  // 「侧边栏 ▾」:宿主说得出默认怎么打开、也接了菜单才摆;打不开的那行不摆。
  const mode = () => (props.canOpen && commands().onOutputMenu ? commands().outputOpenMode?.(props.output) ?? null : null);
  return (
    <Show
      when={mode()}
      fallback={
        <Show when={props.canOpen}>
          <span data-slot="file-change-open" class={chevron} aria-hidden="true">
            <IconChevronRight />
          </span>
        </Show>
      }
    >
      {(mode) => (
        <button
          type="button"
          data-slot="file-change-mode"
          class={mode().menu ? modeButton : `${modeButton} ${actionButton}`}
          aria-haspopup={mode().menu ? 'menu' : undefined}
          // Several rows each have one: the name says which file it acts on.
          aria-label={mode().menu ? translate('transcript.outputOpenWith', { name: props.name }) : translate('transcript.outputActionOf', { action: mode().label, name: props.name })}
          title={props.small && !mode().menu ? mode().label : undefined}
          onClick={(event) => {
            // 只弹菜单(或做那唯一一项),❌ 再冒泡成「点整行」按默认方式打开。
            event.stopPropagation();
            commands().onOutputMenu?.({ output: props.output, itemId: props.itemId, anchor: event.currentTarget });
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Show when={mode().menu} fallback={props.small ? <IconCopy /> : mode().label}>
            <span class={modeLabel}>{mode().label}</span>
            <IconChevronDown />
          </Show>
        </button>
      )}
    </Show>
  );
}
