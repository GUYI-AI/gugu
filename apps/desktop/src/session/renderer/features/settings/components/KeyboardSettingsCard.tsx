import { useHotkeyRecorder, type Hotkey } from '@tanstack/react-hotkeys';
import { RotateCcw, X } from '@/lib/icons'
import React, { useEffect, useState } from 'react';
import { commandRegistry } from '@renderer/lib/commands/registry';
import { commandCategoryLabel, commandDescription, commandLabel } from '@renderer/lib/commands/command-copy';
import { useAppSettingsKey, type AppSettingsKeyApi } from '@renderer/features/settings/use-app-settings-key';
import type { AppSettings } from '@shared/core/app-settings';
import { SHORTCUTS_BY_CATEGORY } from '@shared/commands';
import { defaultShortcutOwner, isVimCommand, sameShortcut, shortcutConflict } from '@shared/effective-hotkey';
import { SettingsGroup, SettingsNote, SettingsRow } from '@/components/settings/SettingsPrimitives';
import { Switch } from '@/components/ui/Switch';
import { vimNavigationHint } from './vim-navigation-hint';
import { SettingValue } from './SettingControls';
import { toast } from '@renderer/lib/hooks/use-toast';
import {
  getEffectiveHotkey,
  type CommandId,
} from '@renderer/lib/hooks/useKeyboardShortcuts';
import { Button } from '@renderer/lib/ui/button';
import { SearchInput } from '@renderer/lib/ui/search-input';
import { Shortcut } from '@renderer/lib/ui/shortcut';
import { describeHotkey, formatHotkeyText } from '@renderer/lib/ui/shortcut-format';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@renderer/lib/ui/tooltip';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { terminalShown, useTerminalEnabled } from '../use-terminal-enabled';

/** 只对终端起作用的快捷键:「终端」开关关着时不列(终端整个不出现,它们也就无事可做)。 */
const TERMINAL_SHORTCUTS: ReadonlySet<CommandId> = new Set<CommandId>(['session.newTerminal']);

const NO_OVERRIDES: AppSettings['keyboard'] = {};

const MODIFIER_WORDS = new Set(['mod', 'meta', 'cmd', 'command', 'control', 'ctrl', 'alt', 'option', 'shift']);
const MODIFIER_CAPS = new Set(['⌘', '⌃', '⌥', '⇧']);

/** Taken one by one from `pool`: every item of `wanted` is there (a multiset subset). */
function within<T>(wanted: readonly T[], pool: readonly T[]): boolean {
  const left = [...pool];
  return wanted.every((item) => {
    const at = left.indexOf(item);
    if (at < 0) return false;
    left.splice(at, 1);
    return true;
  });
}

/**
 * A key typed into the search, its parts in any order: as the keycaps write it (⌘⇧N finds ⇧⌘N) or as text
 * (shift+mod+n). Modifiers alone find every key that has them; once the key itself is typed the modifiers must be
 * exactly these (⌘N does not find ⇧⌘N). A lone "+" or space is no key.
 */
function keyMatches(hotkey: Hotkey, needle: string): boolean {
  const parts = needle.toLowerCase().split(/[\s+]+/).filter(Boolean);
  if (parts.length === 0) return false;
  const exact = (typed: readonly string[], key: readonly string[], modifier: (part: string) => boolean) =>
    within(typed, key) && (typed.every(modifier) || within(key.filter(modifier), typed.filter(modifier)));
  const words = hotkey.toLowerCase().split('+');
  if (exact(parts, words, (word) => MODIFIER_WORDS.has(word))) return true;
  return exact([...parts.join('')], [...formatHotkeyText(hotkey).toLowerCase()], (char) => MODIFIER_CAPS.has(char));
}

const KeyboardSettingsCard: React.FC = () => {
  const api = useAppSettingsKey('keyboard');
  return (
    <SettingValue reading={api.settings} placeholder="h-64 w-full">
      {({ value }) => <KeyboardSettingsForm keyboard={value} api={api} />}
    </SettingValue>
  );
};

const KeyboardSettingsForm: React.FC<{ keyboard: AppSettings['keyboard']; api: AppSettingsKeyApi<'keyboard'> }> = ({ keyboard, api }) => {
  const terminalEnabled = terminalShown(useTerminalEnabled());
  const { update, isSaving: saving, resetField } = api;
  const { translate } = useSessionMessages();

  const [editingKey, setEditingKey] = useState<CommandId | null>(null);
  const [query, setQuery] = useState('');
  const [onlyChanged, setOnlyChanged] = useState(false);

  const rejectConflict = (owner: CommandId) => {
    toast({
      title: translate('keyboard.conflictTitle'),
      description: translate('keyboard.conflictDescription', { label: commandLabel(owner) }),
      variant: 'destructive',
    });
    recorder.cancelRecording();
    setEditingKey(null);
  };

  const recorder = useHotkeyRecorder({
    onRecord: (hotkey: Hotkey) => {
      if (!editingKey) return;

      const conflictKey = shortcutConflict(editingKey, hotkey, keyboard);
      if (conflictKey) {
        rejectConflict(conflictKey);
        return;
      }

      update({ [editingKey]: hotkey });
      toast({
        title: translate('keyboard.updatedTitle'),
        description: translate('keyboard.updatedDescription', {
          label: commandLabel(editingKey),
          hotkey: describeHotkey(hotkey),
        }),
      });
      setEditingKey(null);
    },
    onCancel: () => setEditingKey(null),
  });

  const startCapture = (key: CommandId) => {
    setEditingKey(key);
    recorder.startRecording();
  };

  useEffect(() => {
    if (!recorder.isRecording) return;
    return commandRegistry.pauseShortcuts();
  }, [recorder.isRecording]);

  const handleReset = (key: CommandId) => {
    const owner = defaultShortcutOwner(key, keyboard);
    resetField(key);
    toast({
      title: translate('keyboard.resetTitle'),
      description: owner ? translate('keyboard.defaultInUse', { label: commandLabel(owner) })
        : translate('keyboard.resetDescription', { label: commandLabel(key) }),
    });
  };

  const handleClear = (key: CommandId) => {
    update({ [key]: null });
    toast({
      title: translate('keyboard.removedTitle'),
      description: translate('keyboard.removedDescription', { label: commandLabel(key) }),
    });
  };

  const visible = (key: CommandId) => (terminalEnabled || !TERMINAL_SHORTCUTS.has(key)) && (keyboard.vimNavigation || !isVimCommand(key));
  // Changed = bound to something other than its default (a key recorded again as its own default is not a change).
  const changed = (key: CommandId) => {
    const now = getEffectiveHotkey(key, keyboard);
    const factory = getEffectiveHotkey(key, NO_OVERRIDES);
    return now === null ? factory !== null : !sameShortcut(now, factory);
  };
  const needle = query.trim().toLowerCase();
  // 搜名字、说明、分组名,也搜按键本身(keyMatches)。
  const matches = (key: CommandId, category: string) => {
    if (!needle) return true;
    if ([commandLabel(key), commandDescription(key), category].some((text) => text.toLowerCase().includes(needle))) return true;
    const hotkey = getEffectiveHotkey(key, keyboard);
    return hotkey !== null && keyMatches(hotkey, needle);
  };
  const changedCount = [...SHORTCUTS_BY_CATEGORY.values()].flat().filter(([key]) => visible(key) && changed(key)).length;
  const groups = [...SHORTCUTS_BY_CATEGORY]
    .map(([category, shortcuts]) => [category, shortcuts.filter(([key]) =>
      visible(key) && (!onlyChanged || changed(key)) && matches(key, commandCategoryLabel(category)))] as const)
    .filter(([, shortcuts]) => shortcuts.length > 0);

  // 一个快捷键一行:名字在左(说明悬停才出),键帽在右,点键帽录新键;改过的行名字后面有个点。
  const row = (key: CommandId) => {
    const effectiveHotkey = getEffectiveHotkey(key, keyboard);
    const displacedBy = keyboard[key] === undefined && defaultShortcutOwner(key, keyboard);
    const capturing = editingKey === key && recorder.isRecording;
    const showClear = effectiveHotkey !== null;
    const showReset = keyboard[key] !== undefined;
    const showActions = showClear || showReset;
    return (
      <SettingsRow
        key={key}
        data-command-id={key}
        className="group/shortcut"
        title={
          <span className="inline-flex items-center gap-2" title={commandDescription(key)}>
            {commandLabel(key)}
            {changed(key) ? <span aria-label={translate('keyboard.changedOnly')} className="h-1.5 w-1.5 rounded-full bg-primary-button-background" /> : null}
          </span>
        }
        description={displacedBy ? translate('keyboard.defaultInUse', { label: commandLabel(displacedBy) }) : undefined}
        control={
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {capturing ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-w-[80px] animate-pulse"
                  onClick={() => recorder.cancelRecording()}
                  disabled={saving}
                >
                  {translate('keyboard.pressKeys')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => recorder.cancelRecording()}
                  disabled={saving}
                >
                  {translate('common.cancel')}
                </Button>
              </>
            ) : (
              <>
                {showActions && (
                  <div className="pointer-events-none flex items-center gap-1 opacity-0 transition-opacity group-hover/shortcut:pointer-events-auto group-hover/shortcut:opacity-100">
                    <TooltipProvider delay={150}>
                      {showReset && (
                        <Tooltip>
                          <TooltipTrigger render={<span className="inline-flex" />}>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="text-foreground-muted hover:text-foreground"
                              onClick={() => handleReset(key)}
                              disabled={saving}
                              aria-label={translate('reset.toDefault')}
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent side="top">
                            {translate('reset.toDefault')}
                          </TooltipContent>
                        </Tooltip>
                      )}
                      {showClear && (
                        <Tooltip>
                          <TooltipTrigger render={<span className="inline-flex" />}>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="text-foreground-muted hover:text-foreground"
                              onClick={() => handleClear(key)}
                              disabled={saving}
                              aria-label={translate('keyboard.removeShortcut')}
                            >
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent side="top">
                            {translate('keyboard.removeShortcut')}
                          </TooltipContent>
                        </Tooltip>
                      )}
                    </TooltipProvider>
                  </div>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="min-w-[80px] justify-end px-0 hover:bg-transparent dark:hover:bg-transparent"
                  onClick={() => startCapture(key)}
                  disabled={saving}
                >
                  {effectiveHotkey ? <Shortcut hotkey={effectiveHotkey} variant="keycaps" /> : translate('keyboard.unassignedValue')}
                </Button>
              </>
            )}
          </div>
        }
      />
    );
  };

  return (
    <>
      <SettingsGroup>
        <SettingsRow
          title={translate('keyboard.vimNavigation')}
          description={translate('keyboard.vimDescription', vimNavigationHint(keyboard, translate))}
          control={<Switch aria-label={translate('keyboard.vimNavigation')} checked={keyboard.vimNavigation === true}
            disabled={saving || api.unavailable} onCheckedChange={(vimNavigation) => update({ vimNavigation })} />}
        />
      </SettingsGroup>
      <div className="flex items-center gap-2">
        <SearchInput type="search" value={query} onChange={(event) => setQuery(event.target.value)} containerClassName="min-w-0 flex-1"
          placeholder={translate('keyboard.search')} aria-label={translate('keyboard.search')} />
        <Button type="button" variant={onlyChanged ? 'secondary' : 'ghost'} size="sm" aria-pressed={onlyChanged}
          onClick={() => setOnlyChanged((on) => !on)}>
          {translate('keyboard.changedOnly')}{changedCount > 0 ? ` ${changedCount}` : ''}
        </Button>
      </div>
      {groups.length === 0 ? (
        <SettingsNote>{onlyChanged && !needle ? translate('keyboard.noneChanged') : translate('keyboard.noMatch', { query: query.trim() })}</SettingsNote>
      ) : groups.map(([category, shortcuts]) => (
        <SettingsGroup key={category} title={commandCategoryLabel(category)}>
          {shortcuts.map(([key]) => row(key))}
        </SettingsGroup>
      ))}
    </>
  );
};

export default KeyboardSettingsCard;
