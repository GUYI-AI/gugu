import type { ReactNode } from 'react'
import { Button } from '../ui/Button'
import './phoneAttach.css'

type PhoneAttachEntry = { id: string; label: string; icon: ReactNode; disabled?: boolean; onSelect: () => void }

/**
 * 手机输入框的回形针在键盘位置展开面板，提供照片、拍摄和文件入口。
 * 桌面不走这里:照旧是回形针 / 拖拽 / 粘贴。
 */
export function PhoneAttachPanel({ entries, onClose, original, children }: { entries: PhoneAttachEntry[]; onClose: () => void; original?: ReactNode; children?: ReactNode }) {
  const actions = entries.map((entry) => (
    <Button key={entry.id} variant="ghost" className="gg-phone-attach-tile" disabled={entry.disabled} data-testid={`chat-composer-attach-${entry.id}`}
      onClick={() => { onClose(); entry.onSelect() }}>
      <span className="gg-phone-attach-icon" aria-hidden>{entry.icon}</span>
      {entry.label}
    </Button>
  ))
  return <div className="gg-phone-attach" data-phone-attach-footer={!!original || undefined} data-testid="chat-composer-attach-panel">
    {original ? <>{children}<div className="gg-phone-attach-bar">{actions}{original}</div></> : <>{actions}{children}</>}
  </div>
}
