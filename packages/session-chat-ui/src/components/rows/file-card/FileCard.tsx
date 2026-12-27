/** @jsxImportSource solid-js */
import { Show, type JSX } from 'solid-js';
import { attachmentTypeKey } from '@gugu/core/shared/ui/attachmentType';
import { fileNameParts } from '@gugu/session-shared/file-row';
import '@gugu/session-shared/file-row.css';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { FileMark, IconChevronDown, IconCopy, IconMore } from '@session-chat/components/primitives/icons';
import { useChatTranslator, type ChatTranslator } from '@session-chat/localization';
import type { OpenedOutput } from '@session-chat/model';
import * as css from './file-card.css';

/** The second line of a file that has nothing more to say: the words a group's attachment uses for its type. */
export function fileTypeText(name: string, translate: ChatTranslator): string {
  const type = attachmentTypeKey({ fileName: name, mimeType: '' });
  return type ? translate(`transcript.fileType.${type}`) : /\.([^./]+)$/.exec(name)?.[1].toUpperCase() ?? '';
}

/**
 * One file in an agent's chat, drawn as every file in a message is (`@gugu/session-shared/file-row`): a finished file, a
 * changed file, the head of several changed files. Only the second line and the button at the end differ.
 */
export function FileCard(props: {
  name: string; title?: string; label?: string; icon?: JSX.Element; detail: JSX.Element; end?: JSX.Element;
  disabled?: boolean; onOpen?: () => void; expanded?: boolean; collapseId?: string; outputId?: string;
}) {
  const parts = () => fileNameParts(props.name);
  return (
    <div class="gg-file-row" data-kind="file" data-output-id={props.outputId} title={props.title ?? props.name}>
      <button type="button" class="gg-file-row-main" data-pane-opener={props.onOpen ? '' : undefined} disabled={props.disabled} aria-label={props.label}
        aria-expanded={props.expanded} data-collapse-id={props.collapseId} onClick={() => props.onOpen?.()}>
        <span class="gg-file-row-icon"><Show when={props.icon} fallback={<FileMark name={props.name} />}>{props.icon}</Show></span>
        <span class="gg-file-row-text">
          <span class="gg-file-row-name"><span>{parts().stem}</span>{parts().suffix}</span>
          <span class="gg-file-row-detail">{props.detail}</span>
        </span>
        <Show when={props.expanded !== undefined}>
          <span class={css.turn} data-open={props.expanded ? '' : undefined}><IconChevronDown /></span>
        </Show>
      </button>
      {props.end}
    </div>
  );
}

/**
 * The host's 「Open with」 menu for this file (⋯; ⌄ is only ever 「unfold」), never a click on the card itself. Where that menu would hold one action, that
 * action's own icon (always a copy). `onPicture`: on a picture's corner, so it carries its own ground.
 */
export function OpenWithButton(props: { output: OpenedOutput; itemId: string; name: string; onPicture?: boolean }) {
  const translate = useChatTranslator();
  const commands = useCommands();
  const mode = () => (commands().onOutputMenu ? commands().outputOpenMode?.(props.output) ?? null : null);
  return (
    <Show when={mode()}>
      {(mode) => (
        <button
          type="button"
          data-slot="file-card-open-with"
          class={props.onPicture ? css.onPicture : css.end}
          aria-haspopup={mode().menu ? 'menu' : undefined}
          // Several cards each have one: the name says which file it acts on.
          aria-label={mode().menu ? translate('transcript.outputOpenWith', { name: props.name }) : translate('transcript.outputActionOf', { action: mode().label, name: props.name })}
          title={mode().label}
          onClick={(event) => {
            event.stopPropagation();
            commands().onOutputMenu?.({ output: props.output, itemId: props.itemId, anchor: event.currentTarget });
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Show when={mode().menu} fallback={<IconCopy />}><IconMore /></Show>
        </button>
      )}
    </Show>
  );
}
