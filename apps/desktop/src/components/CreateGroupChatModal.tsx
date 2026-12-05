import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isImeComposing } from '@/lib/ime'
import { X } from '@/lib/icons'
import { useMobileShell } from '../hooks/useMobileShell'
import { useChatStore } from '../store/chatContext'
import { useToast } from './toastContext'
import { messageForUser } from '../lib/userFacingError'
import { Avatar } from './Avatar'
import { MEMBER_PICKER_SHEET, MemberPicker } from './member-picker/MemberPicker'
import { Button } from './ui/Button'
import { Field } from './ui/Field'
import { IconButton } from './ui/IconButton'
import { Sheet } from './ui/Sheet'

const NAME_SHEET = { desktopWidth: 'min(476px, 100%)', mobileFitContent: true } as const

type Draft = { step: 'name' | 'members'; name: string; chatId: string; picked: readonly string[] | null }
const freshDraft = (): Draft => ({ step: 'name', name: '', chatId: crypto.randomUUID(), picked: null })

// 新建群聊两步:先起群名(头像跟着名字变;群 id 这时就定了,建好的群就是这张脸),再用群里「添加成员」那个选择器拉人。
// 「跳过」= 只有自己的群,之后再加人;「‹」回去改群名,已勾的人还在。关掉重开从头来。
export function CreateGroupChatSheet({ open, onClose, onClosed, onCreated, initialSelectedIds }: {
  open: boolean
  onClose: () => void
  /** 退场放完之后(侧栏这时才打开建好的群)。 */
  onClosed?: () => void
  onCreated: (chatId: string) => void
  /** 通讯录多选建群:选人那一步预先勾上。 */
  initialSelectedIds?: readonly string[]
}) {
  const { t } = useTranslation('contacts')
  const { createGroupChat } = useChatStore('createGroupChat')
  const { toast } = useToast()
  const mobile = useMobileShell()
  const [draft, setDraft] = useState(freshDraft)
  const [creating, setCreating] = useState(false)
  const name = draft.name.trim()

  const create = async (ids: string[]) => {
    setCreating(true)
    try {
      onCreated(await createGroupChat(name, ids, null, draft.chatId))
    } catch (e) {
      toast(t('createGroup.failed'), 'error', messageForUser(e))
    } finally {
      setCreating(false)
    }
  }
  const next = () => { if (name) setDraft((d) => ({ ...d, step: 'members' })) }

  const members = draft.step === 'members'
  return (
    <Sheet open={open} onClose={onClose} onClosed={() => { setDraft(freshDraft()); onClosed?.() }}
      {...(members ? MEMBER_PICKER_SHEET : NAME_SHEET)} testId="create-group-modal" ariaLabel={t('createGroup.title')}>
      {members ? (
        <MemberPicker
          title={t('group.picker.title', { ns: 'messaging' })}
          confirmLabel={() => t('createGroup.create')}
          busy={creating}
          busyLabel={t('createGroup.creating')}
          initialSelectedIds={draft.picked ?? initialSelectedIds}
          underlineMobileSources
          onBack={(picked) => setDraft((d) => ({ ...d, step: 'name', picked }))}
          besideConfirm={<Button variant="ghost" size={mobile ? 'lg' : 'md'} disabled={creating} onClick={() => void create([])} data-testid="create-group-skip">{t('createGroup.skip')}</Button>}
          onConfirm={create}
          onClose={onClose}
        />
      ) : (
        <div className="flex flex-col">
          <div className="flex items-center gap-2 !px-5 !pt-5 !pb-2">
            <h3 className="m-0 min-w-0 flex-1 truncate text-[length:var(--font-title)] leading-[var(--lh-title)] font-semibold text-[var(--text-primary)]">{t('createGroup.title')}</h3>
            <IconButton aria-label={t('common.close')} onClick={onClose}><X size={18} /></IconButton>
          </div>
          <Field.Root className="gap-2 !px-5 !pt-2 !pb-5">
            <Field.Label>{t('createGroup.nameLabel')}</Field.Label>
            <div className="flex items-center gap-3">
              <Avatar variant="group" seed={draft.chatId} name={name} size="md" />
              <Field.Input value={draft.name} onChange={(event) => setDraft((d) => ({ ...d, name: event.target.value }))} autoFocus
                onKeyDown={(event) => { if (event.key === 'Enter' && !isImeComposing(event)) { event.preventDefault(); next() } }}
                className="min-h-[var(--control-h-xl)] flex-1" data-testid="create-group-name" />
            </div>
          </Field.Root>
          <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--page)] !px-5 !pt-3 !pb-4">
            <Button variant="secondary" size={mobile ? 'lg' : 'md'} onClick={onClose}>{t('common.cancel')}</Button>
            <Button variant="primary" size={mobile ? 'lg' : 'md'} disabled={!name} onClick={next} data-testid="create-group-next">{t('createGroup.next')}</Button>
          </div>
        </div>
      )}
    </Sheet>
  )
}
