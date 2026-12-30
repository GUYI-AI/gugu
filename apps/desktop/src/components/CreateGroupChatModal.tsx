import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit'
import { resourceUsage } from '@/lib/usage/resources'
import { atCapacity, useLimitUsage } from '@/lib/usage/useLimitItems'
import { GroupCreationLimit } from './usage/GroupCreationLimit'
import { useState, type ReactNode } from 'react'
import { TOUR_GROUP_CREATED } from '@/lib/productTourTask'
import { useTranslation } from 'react-i18next'
import { brand, inLanguage } from '@/lib/brand'
import { isImeComposing } from '@/lib/ime'
import { cn } from '@/lib/cn'
import { X } from '@/lib/icons'
import { useMobileShell } from '../hooks/useMobileShell'
import { useChatStore } from '../store/chatContext'
import { useToast } from './toastContext'
import { confirmInvite } from '../lib/groups/inviteConfirm'
import { messageForUser } from '../lib/userFacingError'
import { Avatar } from './Avatar'
import { MEMBER_PICKER_SHEET, MemberPicker } from './member-picker/MemberPicker'
import { Button } from './ui/Button'
import { Field } from './ui/Field'
import { IconButton } from './ui/IconButton'
import { Sheet } from './ui/Sheet'

const NAME_SHEET = { desktopWidth: 'min(476px, 100%)', mobileFitContent: true } as const
const GROUP_CREATION = ['groups_per_user']

type Draft = { step: 'name' | 'members'; name: string; chatId: string; picked: readonly string[] | null }
const freshDraft = (): Draft => ({ step: 'name', name: '', chatId: crypto.randomUUID(), picked: null })

// 新建群聊两步:先起群名(头像跟着名字变;群 id 这时就定了,建好的群就是这张脸),再用群里「添加成员」那个选择器拉人。
// 可以创建只有自己的群,之后再加人;「‹」回去改群名,已勾的人还在。关掉重开从头来。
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
  const [refusal, setRefusal] = useState<string | null>(null)
  // While the person is still being asked nothing has started, so the button keeps its own words (greyed).
  const [busy, setBusy] = useState<'asking' | 'creating' | null>(null)
  const usage = useLimitUsage(open && busy !== 'creating' ? GROUP_CREATION : null)
  const limit = usage?.items.find(row => row.key === 'groups_per_user')
  const full = atCapacity(limit)
  const name = draft.name.trim()

  const create = async (ids: string[]) => {
    if (full || busy) return
    setRefusal(null)
    setBusy('asking')
    try {
      const go = await confirmInvite({ newGroup: name }, ids, 'create')
      if (!go) return
      setBusy('creating')
      const chatId = await createGroupChat(name, ids, null, draft.chatId, go.confirmed)
      onCreated(chatId)
      window.dispatchEvent(new CustomEvent(TOUR_GROUP_CREATED, { detail: { chatId } }))
    } catch (e) {
      const denied = resourceLimitMessage(e)
      if (denied) {
        setRefusal(denied)
        void resourceUsage.refresh(null)
      } else toast(t('createGroup.failed'), 'error', messageForUser(e))
    } finally {
      setBusy(null)
    }
  }
  const next = () => { if (name && !full) setDraft((d) => ({ ...d, step: 'members' })) }

  const members = draft.step === 'members'
  const advice = full || limit?.warning || refusal
    ? <GroupCreationLimit item={limit} upgrade={usage?.upgrade} onClose={onClose} refusal={refusal} /> : null
  return (
    <Sheet open={open} onClose={onClose} focusFrame={mobile} onClosed={() => { setDraft(freshDraft()); setRefusal(null); onClosed?.() }}
      {...(members ? MEMBER_PICKER_SHEET : NAME_SHEET)} testId="create-group-modal" ariaLabel={t('createGroup.title')}>
      {members ? (
        <MemberPicker
          title={t('group.picker.title', { ns: 'messaging' })}
          confirmLabel={() => t('createGroup.create')}
          busy={busy !== null || full}
          footer={advice && <div className="px-5 py-2">{advice}</div>}
          busyLabel={busy === 'creating' ? t('createGroup.creating') : undefined}
          initialSelectedIds={draft.picked ?? initialSelectedIds}
          underlineMobileSources
          phoneCreateGroup={mobile}
          onBack={(picked) => { setRefusal(null); setDraft((d) => ({ ...d, step: 'name', picked })) }}
          allowEmptySelection
          onConfirm={create}
          onClose={onClose}
        />
      ) : (
        <GroupNameStep draft={draft} mobile={mobile} full={full} advice={advice}
          onNameChange={(value) => setDraft((d) => ({ ...d, name: value }))} onClose={onClose} onNext={next} />
      )}
    </Sheet>
  )
}

function GroupNameStep({ draft, mobile, full, advice, onNameChange, onClose, onNext }: {
  draft: Draft
  mobile: boolean
  full: boolean
  advice: ReactNode
  onNameChange: (value: string) => void
  onClose: () => void
  onNext: () => void
}) {
  const { t, i18n } = useTranslation('contacts')
  const name = draft.name.trim()
  // The brand is only the blank phone preview, never a name in the editable draft.
  const avatarName = mobile && !name ? inLanguage(brand().name, i18n.language) : name
  const groupNameInput = <Field.Input value={draft.name} onChange={(event) => onNameChange(event.target.value)} autoFocus={!mobile}
    onKeyDown={(event) => { if (event.key === 'Enter' && !isImeComposing(event)) { event.preventDefault(); onNext() } }}
    className="min-h-[var(--control-h-xl)] flex-1" data-testid="create-group-name" />
  return (
    <div className="flex flex-col" data-phone-group-name={mobile ? '' : undefined}>
      {mobile ? <PhoneBottomSheetHeader title={t('createGroup.title')} onClose={onClose} /> : <div className="gg-group-name-header flex items-center gap-2 !px-5 !pt-5 !pb-2">
        <h3 className="m-0 min-w-0 flex-1 truncate text-[length:var(--font-title)] leading-[var(--lh-title)] font-semibold text-[var(--fg)]">{t('createGroup.title')}</h3>
        <IconButton aria-label={t('common.close')} onClick={onClose}><X size={18} /></IconButton>
      </div>}
      <Field.Root className={cn("gg-group-name-fields gap-2 !px-5", !mobile && "!pt-2 !pb-5")}>
        {!mobile ? <Field.Label>{t('createGroup.nameLabel')}</Field.Label> : null}
        <div className={mobile ? "flex items-center gap-2" : "flex items-center gap-3"}>
          <Avatar variant="group" seed={draft.chatId} name={avatarName} size={mobile ? 44 : 'md'} />
          {mobile ? <Field.Label>{t('createGroup.nameLabel')}</Field.Label> : groupNameInput}
        </div>
        {mobile ? groupNameInput : null}
        {advice}
      </Field.Root>
      <div className={cn("gg-group-name-actions flex justify-end !px-5", !mobile && "gap-2 border-t border-[var(--border-subtle)] bg-[var(--page)] !pt-3 !pb-4")}>
        <Button variant="secondary" size={mobile ? 'lg' : 'md'} onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" size={mobile ? 'lg' : 'md'} disabled={!name || full} onClick={onNext} className="gg-group-name-next" data-testid="create-group-next">{t('createGroup.next')}</Button>
      </div>
    </div>
  )
}
