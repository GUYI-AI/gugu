import {
  detectPlatform,
  KEY_DISPLAY_SYMBOLS,
  MAC_MODIFIER_SYMBOLS,
  parseHotkey,
  STANDARD_MODIFIER_LABELS,
  type CanonicalModifier,
  type Hotkey,
  type ParsedHotkey,
} from '@tanstack/react-hotkeys';

type Platform = ReturnType<typeof detectPlatform>;

const VISIBLE_KEY_LABELS: Partial<Record<string, string>> = {
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  Backspace: '⌫',
  Delete: 'Del',
  End: 'End',
  Enter: '⏎',
  Escape: 'Esc',
  Home: 'Home',
  PageDown: 'PgDn',
  PageUp: 'PgUp',
  Space: 'Space',
  Tab: 'Tab',
};

const SPOKEN_KEY_LABELS: Record<string, string> = {
  ArrowDown: 'Down Arrow',
  ArrowLeft: 'Left Arrow',
  ArrowRight: 'Right Arrow',
  ArrowUp: 'Up Arrow',
  Backspace: 'Backspace',
  Delete: 'Delete',
  End: 'End',
  Enter: 'Enter',
  Escape: 'Escape',
  Home: 'Home',
  PageDown: 'Page Down',
  PageUp: 'Page Up',
  Space: 'Space',
  Tab: 'Tab',
};

const OPTICAL_ALIGN_CLASS: Record<string, string> = {
  '(': '-translate-y-px',
  ')': '-translate-y-px',
  '+': '-translate-y-px',
  ',': '-translate-y-px',
  '-': '-translate-y-px',
  '.': '-translate-y-px',
  ':': '-translate-y-px',
  ';': '-translate-y-px',
  '=': '-translate-y-px',
  '[': '-translate-y-px',
  ']': '-translate-y-px',
  '{': '-translate-y-px',
  '}': '-translate-y-px',
  '/': '-translate-y-px',
  '\\': '-translate-y-px',
};

const MODIFIER_DISPLAY_ORDER: Record<Platform, Record<CanonicalModifier, number>> = {
  mac: {
    Control: 0,
    Alt: 1,
    Meta: 2,
    Shift: 3,
  },
  windows: {
    Control: 0,
    Alt: 1,
    Shift: 2,
    Meta: 3,
  },
  linux: {
    Control: 0,
    Alt: 1,
    Shift: 2,
    Meta: 3,
  },
};

function isCanonicalModifier(key: string): key is CanonicalModifier {
  return key === 'Control' || key === 'Alt' || key === 'Shift' || key === 'Meta';
}

function normalizeVisibleKeyLabel(key: string): string {
  return key.length === 1 ? key.toUpperCase() : key;
}

function normalizeSpokenKeyLabel(key: string): string {
  const normalized = normalizeVisibleKeyLabel(key);
  return normalized.replace(/([a-z])([A-Z])/g, '$1 $2');
}

function describeModifier(modifier: CanonicalModifier, platform: Platform): string {
  if (platform === 'mac') {
    return (
      {
        Alt: 'Option',
        Control: 'Control',
        Meta: 'Command',
        Shift: 'Shift',
      } satisfies Record<CanonicalModifier, string>
    )[modifier];
  }

  return (
    {
      Alt: 'Alt',
      Control: 'Control',
      Meta: 'Windows',
      Shift: 'Shift',
    } satisfies Record<CanonicalModifier, string>
  )[modifier];
}

function modifierSortValue(modifier: CanonicalModifier, platform: Platform): number {
  return MODIFIER_DISPLAY_ORDER[platform][modifier];
}

export function getShortcutKeys(
  parsed: ParsedHotkey,
  platform: Platform = detectPlatform()
): string[] {
  return [
    ...[...parsed.modifiers].sort(
      (a, b) => modifierSortValue(a, platform) - modifierSortValue(b, platform)
    ),
    parsed.key,
  ];
}

export function formatShortcutKey(key: string, platform: Platform = detectPlatform()): string {
  if (isCanonicalModifier(key)) {
    return platform === 'mac' ? MAC_MODIFIER_SYMBOLS[key] : STANDARD_MODIFIER_LABELS[key];
  }

  return VISIBLE_KEY_LABELS[key] ?? KEY_DISPLAY_SYMBOLS[key] ?? normalizeVisibleKeyLabel(key);
}

export function getShortcutKeyOpticalAlignClass(key: string): string | undefined {
  return OPTICAL_ALIGN_CLASS[key];
}

export function describeShortcut(
  parsed: ParsedHotkey,
  platform: Platform = detectPlatform()
): string {
  const parts = getShortcutKeys(parsed, platform).map((key) => {
    if (isCanonicalModifier(key)) return describeModifier(key, platform);
    return SPOKEN_KEY_LABELS[key] ?? normalizeSpokenKeyLabel(key);
  });
  return parts.join(' ');
}

export function describeHotkey(hotkey: Hotkey): string {
  const platform = detectPlatform();
  return describeShortcut(parseHotkey(hotkey, platform), platform);
}

/** 纯文本形,给原生 title 与菜单用:mac 连写符号(⇧⌘S),其余平台用 + 连(Ctrl+Shift+S)。 */
export function formatHotkeyText(hotkey: Hotkey, platform: Platform = detectPlatform()): string {
  // macOS text labels follow the menu convention, with Shift before Command.
  const keys = getShortcutKeys(parseHotkey(hotkey, platform), platform);
  const text = keys.map((key) => formatShortcutKey(key, platform));
  return platform === 'mac' ? text.join('').replace('⌘⇧', '⇧⌘') : text.join('+');
}

/** What a person may type for one part of a key, by the modifier it names (`mod` is this platform's own). */
const MODIFIER_NAMES: Record<string, CanonicalModifier | 'Mod'> = {
  mod: 'Mod', ctrl: 'Control', control: 'Control', '⌃': 'Control', alt: 'Alt', option: 'Alt', opt: 'Alt', '⌥': 'Alt',
  shift: 'Shift', '⇧': 'Shift', cmd: 'Meta', command: 'Meta', meta: 'Meta', win: 'Meta', windows: 'Meta', super: 'Meta', '⌘': 'Meta',
};
const MODIFIER_SYMBOLS = /[⌃⌥⇧⌘]/g;

/**
 * A key typed into a search (「⇧⌘N」, 「⌘⇧N」, 「Ctrl+Shift+N」, 「shift+mod+n」): its parts in any order, as the keycaps or
 * the text write them. Modifiers alone find every key that has them; once the key itself is typed the modifiers must
 * be exactly these (⌘N / Ctrl+N is not ⇧⌘N / Ctrl+Shift+N). Nothing else counts as a key: a lone 「+」 finds nothing.
 */
export function hotkeyMatchesQuery(hotkey: Hotkey, query: string, platform: Platform = detectPlatform()): boolean {
  const typed: string[] = [];
  for (const word of query.toLowerCase().split(/[\s+]+/)) {
    typed.push(...(word.match(MODIFIER_SYMBOLS) ?? []));
    const rest = word.replace(MODIFIER_SYMBOLS, '');
    if (rest) typed.push(rest);
  }
  if (typed.length === 0) return false;
  const mods = new Set<CanonicalModifier>();
  const keys: string[] = [];
  for (const part of typed) {
    const name = MODIFIER_NAMES[part];
    if (name) mods.add(name === 'Mod' ? (platform === 'mac' ? 'Meta' : 'Control') : name);
    else keys.push(part);
  }
  const parsed = parseHotkey(hotkey, platform);
  if (![...mods].every((mod) => parsed.modifiers.includes(mod))) return false;
  if (keys.length === 0) return true;
  const key = keys.join('');
  return parsed.modifiers.length === mods.size
    && (key === parsed.key.toLowerCase()
      || key === formatShortcutKey(parsed.key, platform).toLowerCase()
      || key === SPOKEN_KEY_LABELS[parsed.key]?.replaceAll(' ', '').toLowerCase());
}
