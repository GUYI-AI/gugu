import { Archive, ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUpToLine, ChevronDown, ChevronUp, ExternalLink, FileDiff, Files, FolderOpen, FolderPlus, Globe, Library, MessageSquare, MessageSquarePlus, MessageSquareShare, Palette, Pin, RefreshCw, Settings, SquareTerminal, Terminal, TextCursorInput, UserPlus, Users, Zap, Clock, type IconComponent } from '@/lib/icons'
import { Activity, Bot, Columns2, Copy, Expand, GitBranch, GitPullRequest, ListChecks, PanelBottom, PanelLeft, PanelRight, Paperclip, PenLine, PhoneChatKeyboard, Search, SquarePlus, SquareX, Undo2, User } from '@/lib/icons'

/**
 * Maps the string iconKey tokens defined in src/shared/commands.ts to their
 * IconComponent components. The shared layer stays free of renderer imports — it
 * stores only the string key, and the renderer resolves it here.
 */
const COMMAND_ICONS = {
  settings: Settings,
  'folder-plus': FolderPlus,
  history: Archive,
  'folder-open': FolderOpen,
  library: Library,
  bolt: Zap,
  'arrow-left': ArrowLeft,
  'arrow-right': ArrowRight,
  'message-square-plus': MessageSquarePlus,
  'columns-2': Columns2,
  'file-diff': FileDiff,
  'message-square': MessageSquare,
  'message-square-share': MessageSquareShare,
  palette: Palette,
  files: Files,
  terminal: Terminal,
  'panel-bottom': PanelBottom,
  'panel-right': PanelRight,
  'square-terminal': SquareTerminal,
  globe: Globe,
  'refresh-cw': RefreshCw,
  'text-cursor-input': TextCursorInput,
  'external-link': ExternalLink,
  'git-pull-request': GitPullRequest,
  'arrow-down-to-line': ArrowDownToLine,
  'arrow-up-to-line': ArrowUpToLine,
  pin: Pin,
  archive: Archive,
  'chevron-down': ChevronDown,
  'chevron-up': ChevronUp,
  users: Users,
  'user-plus': UserPlus,
  clock: Clock,
  keyboard: PhoneChatKeyboard,
  copy: Copy,
  'list-plus': Paperclip,
  'git-commit': GitBranch,
  'check-all': ListChecks,
  bot: Bot,
  search: Search,
  'panel-left': PanelLeft,
  'square-x': SquareX,
  undo: Undo2,
  'square-plus': SquarePlus,
  expand: Expand,
  pen: PenLine,
  activity: Activity,
  user: User,
} satisfies Record<string, IconComponent>;

export function getCommandIcon(iconKey: string | undefined): IconComponent | undefined {
  if (!iconKey) return undefined;
  return (COMMAND_ICONS as Record<string, IconComponent>)[iconKey];
}
