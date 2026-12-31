import { Bell, Eye, Globe, MessageCircle, Pencil, Terminal, Users } from '@/lib/icons';
import type { DeclaredPermission } from '@shared/extensions/catalog';

export function PermissionIcon({ permission, side }: { permission: DeclaredPermission; side: 'see' | 'do' }) {
  // 照原型:看 = 眼睛;做按做的是什么(跑程序 / 替 agent 动手 / 通知 / 替人发话 / 联网),其余一支笔。
  if (side === 'see') return <Eye className="size-4" />;
  if (permission.kind === 'network') return <Globe className="size-4" />;
  if (permission.key === 'agents:tools') return <Terminal className="size-4" />;
  if (permission.key.startsWith('agents:control')) return <Users className="size-4" />;
  if (permission.key === 'notifications') return <Bell className="size-4" />;
  if (permission.key === 'chat:relay') return <MessageCircle className="size-4" />;
  return <Pencil className="size-4" />;
}
