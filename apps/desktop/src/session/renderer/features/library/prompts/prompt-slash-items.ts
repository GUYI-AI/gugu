import { metadataSeparator } from '@/i18n/format'
import type { CommandItem } from '@gugu/session-ui/react/components';
import { platform } from '@/platform';
import { peekInstalledApps } from '@renderer/features/apps/installed-apps';
import { filterSlashCommands } from '@renderer/features/sessions/acp/slash-command-matching';
import { revealSessionpage } from '@/hooks/useSessionpageReveal';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { withOverrides, type PromptLibrary, type PromptLibraryPrompt } from '@shared/prompt-library';

/**
 * The prompts of the composer's `/` menu, one list for the chat composer and the session's: the person's own under
 * `mine`, then each enabled App's under its name (`contributes.prompts`). A prompt is plain text: picking it inserts a
 * folded block whose token is the text itself (`slashCommand`, kind `prompt`), so what is sent is exactly that text.
 * An App prompt's other-language titles ride in the description, so `/` finds it by either title; one the person edited
 * shows their text, one they hid is left out.
 *
 * The person's group has a + to the page its prompts are kept on, the skills Installed page (`runPromptCommand`), also
 * before they have any; a device without that page has none.
 */
const MANAGE_PROMPTS = 'prompts:manage';
export function promptSlashItems(mine: readonly PromptLibraryPrompt[], overrides: PromptLibrary['overrides'], mineSection: string, query: string, sharedSection = false): CommandItem[] {
  const own = mine.map((prompt) => item(`prompt:${prompt.id}`, prompt.title, undefined, prompt.prompt, mineSection));
  const installed = peekInstalledApps();
  const apps = withOverrides(installed ? installed.appPrompts : [], overrides).filter((prompt) => prompt.state !== 'hidden').map((prompt) =>
    item(`app-prompt:${prompt.key}`, prompt.title, prompt.otherTitles.join(metadataSeparator()) || undefined, prompt.prompt, prompt.appName));
  const found = filterSlashCommands([...own, ...apps], query);
  if (!platform.capabilities.sessionHost || (query && !found.some((prompt) => sharedSection || prompt.section === mineSection))) return found;
  const label = translateSessionMessage('chat.managePrompts');
  return [{ id: MANAGE_PROMPTS, name: label, label, behavior: 'execute', section: mineSection, sectionAction: true }, ...found];
}

/** A `/` item that does something itself instead of going into the words (`behavior: 'execute'`). */
export function runPromptCommand({ id }: CommandItem): void {
  if (id !== MANAGE_PROMPTS) return;
  revealSessionpage();
  // Loaded on use: apps-location brings the app state, which every composer importing this list would otherwise load.
  void import('@renderer/features/apps/apps-location').then(({ openAppsLocation }) => openAppsLocation({ tab: 'skills', installed: {} }));
}

function item(id: string, title: string, otherTitle: string | undefined, text: string, section: string): CommandItem {
  const preview = text.split(/\r?\n/, 1)[0] ?? '';
  return {
    id,
    name: title,
    label: title,
    description: otherTitle ? `${otherTitle}: ${preview}` : preview,
    behavior: 'insert',
    kind: 'prompt',
    token: text,
    section,
  };
}
