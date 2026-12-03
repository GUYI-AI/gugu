/** @jsxImportSource solid-js */
import { Show } from 'solid-js';
import type { MeasureCtx } from '@session-chat/core/define';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { IconChevronDown, IconChevronRight } from '@session-chat/components/primitives/icons';
import { useChatTranslator } from '@session-chat/localization';
import type { OpenedOutput } from '@session-chat/model';
import { readableLabel } from '../readable-label';
import { chevron, modeButton, modeLabel } from './file-change-summary.css';

export const FILE_CHANGE_ROW_HEIGHT = 72;

/** The width the row's end takes: 「Open with ▾」 where the host has that menu (only ▾ when narrow), else the › of an openable row. */
export function outputControlWidth(output: OpenedOutput, ctx: MeasureCtx, canOpen: boolean): number {
  const commands = ctx.commands;
  const mode = canOpen && commands?.onOutputMenu ? commands.outputOpenMode?.(output) : null;
  return mode ? ctx.width - 26 <= 260 ? 26 : readableLabel(mode, ctx, ctx.width, 14, 20).width + 32 : canOpen ? 16 : 0;
}

/**
 * The row's end, wherever a file's row is drawn (an output card, the Edited card): its 「Open with ▾」, which opens the
 * host's menu and never counts as a click on the row; else the › of a row that opens.
 */
export function OutputRowEnd(props: { output: OpenedOutput; itemId: string; name: string; canOpen: boolean; fromFileChange?: boolean }) {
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
      {(label) => (
        <button
          type="button"
          data-slot="file-change-mode"
          class={modeButton}
          aria-haspopup="menu"
          aria-label={translate('transcript.outputOpenWith', { name: props.name })}
          onClick={(event) => {
            // 只弹菜单,❌ 再冒泡成「点整行」按默认方式打开。
            event.stopPropagation();
            commands().onOutputMenu?.({ output: props.output, itemId: props.itemId, anchor: event.currentTarget, ...(props.fromFileChange ? { fromFileChange: true } : {}) });
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <span class={modeLabel}>{label()}</span>
          <IconChevronDown />
        </button>
      )}
    </Show>
  );
}
