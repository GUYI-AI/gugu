import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import type { GroupChatSettings } from '@gugu/core/shared/types/chat'
import { useGroupAvatarUpload } from './useGroupAvatarUpload'
import { Avatar } from '../Avatar'
import { Button } from '../ui/Button'
import { Sheet } from '../ui/Sheet'
import { GroupAvatarAgentPicker } from './GroupAvatarAgentPicker'
import { useAskForGroupAvatar, useGroupAvatarDrawers } from './useGroupAvatarDrawers'
import { ChevronDown, Image } from '@/lib/icons'
import '../ui/ask.css'

/** The group card and details expose the same face, permissions, image drop and editor. */
export function GroupAvatarControl({ chatId, name, settings, fallbackUrl, size, setAvatarUrl, onError, square, testId = 'group-avatar' }: {
  chatId: string
  name: string
  settings: GroupChatSettings | null
  fallbackUrl?: string | null
  size: number
  setAvatarUrl: (url: string | null) => void
  onError: (error: string | null) => void
  square?: boolean
  testId?: string
}) {
  const { t } = useTranslation('messaging')
  const [editing, setEditing] = useState(false)
  const [dragging, setDragging] = useState(false)
  const canEdit = settings?.can_manage === true
  const url = settings ? settings.avatar_url : fallbackUrl
  const { avatarUploading, handleAvatarFile, handleAvatarReset } = useGroupAvatarUpload({
    chatId, viewerIsManager: canEdit, setAvatarUrl, setActionError: onError,
  })
  const face = <Avatar variant="group" seed={chatId} name={name} avatarUrl={url} size={size} />
  if (!canEdit) return <span data-testid={testId}>{face}</span>
  return <>
    <Button variant="ghost" data-testid={testId} aria-label={t('group.settings.changeAvatar')} title={t('group.settings.changeAvatar')}
      disabled={avatarUploading} onClick={() => setEditing(true)}
      onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => { event.preventDefault(); setDragging(false); void handleAvatarFile(event.dataTransfer.files[0]) }}
      className={`relative grid h-fit min-h-0 w-fit shrink-0 cursor-pointer max-[719px]:min-h-0 place-items-center overflow-hidden border-0 bg-transparent p-0 disabled:cursor-default ${square ? 'rounded-[var(--radius-2xl)]' : 'rounded-[var(--radius-avatar)]'} ${dragging ? 'outline-1 outline-dashed outline-[var(--primary)]' : ''}`}>
      {face}
      {avatarUploading && <span className="absolute inset-0 grid place-items-center bg-[var(--bg-overlay-modal)] text-[length:var(--font-caption)] text-[var(--color-white)]">{t('group.settings.uploading')}</span>}
    </Button>
    {editing && <GroupAvatarEditor chatId={chatId} groupName={name} avatarUrl={url ?? null} busy={avatarUploading}
      onFile={handleAvatarFile} onReset={handleAvatarReset} onClose={() => setEditing(false)} />}
  </>
}

/** 「修改头像」: a picture of one's own, one drawn by one's Agent in this group, or back to the default face. */
function GroupAvatarEditor({ chatId, groupName, avatarUrl, busy, onFile, onReset, onClose }: {
  chatId: string
  groupName: string
  avatarUrl: string | null
  busy: boolean
  onFile: (file: File) => Promise<void>
  onReset: () => Promise<void>
  onClose: () => void
}) {
  const { t } = useTranslation('messaging')
  const mobile = useMobileShell()
  const close = () => { if (!busy) onClose() }
  const fileInput = useRef<HTMLInputElement>(null)
  const [pickingAgent, setPickingAgent] = useState(false)
  const agents = useGroupAvatarDrawers(chatId)
  const { ask, error, sending } = useAskForGroupAvatar(chatId, onClose)
  const first = agents[0]
  const firstName = first ? first.alias || first.display_name : ''
  if (pickingAgent) return <GroupAvatarAgentPicker agents={agents} error={error} onPick={(agent) => void ask(agent)} onClose={() => setPickingAgent(false)} />
  return (
    <Sheet onClose={close} desktopWidth="400px" mobileFitContent dimNested="soft" testId="group-avatar-editor" ariaLabel={t('group.settings.avatarEditor.title')}>
      {mobile && <PhoneBottomSheetHeader title={t('group.settings.avatarEditor.title')} closeLabel={t('common.close')} onClose={close} disabled={busy} />}
      <div className="gg-askbox-card flex flex-col items-center gap-4 !p-5">
        {!mobile && <h3 className="m-0 self-start text-[length:var(--font-title)] leading-[var(--lh-title)] font-semibold text-[var(--fg)]">{t('group.settings.avatarEditor.title')}</h3>}
        <input ref={fileInput} type="file" accept="image/*" hidden
          onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void onFile(file).then(onClose) }} />
        <div className="flex w-full items-center gap-4">
          <Avatar variant="group" name={groupName} avatarUrl={avatarUrl} seed={chatId} size={96} />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            {first && <div className="flex">
              <Button variant="primary" className={`min-w-0 flex-1 ${agents.length > 1 ? 'rounded-r-none' : ''}`} data-testid="group-avatar-draw"
                title={firstName} disabled={busy || sending} onClick={() => void ask(first)}>
                <Avatar name={firstName} avatarUrl={first.avatar} seed={first.id} size={18} />
                <span className="flex min-w-0 items-center gap-1">
                  <Trans t={t} i18nKey="group.settings.avatarEditor.drawWith" values={{ name: firstName }}
                    components={{ agent: <span className="truncate" /> }} />
                </span>
              </Button>
              {agents.length > 1 && <Button variant="primary" className="rounded-l-none border-l-[var(--primary-fg)] px-2" data-testid="group-avatar-other-agent"
                aria-label={t('group.settings.avatarEditor.otherAgent')} title={t('group.settings.avatarEditor.otherAgent')}
                disabled={busy || sending} onClick={() => setPickingAgent(true)}><ChevronDown className="size-4" /></Button>}
            </div>}
            <Button data-testid="group-avatar-upload" disabled={busy} onClick={() => fileInput.current?.click()}>
              <Image className="size-4" />{t('group.settings.avatarEditor.upload')}
            </Button>
          </div>
        </div>
        {error && <p role="alert" className="m-0 text-[length:var(--font-caption)] text-[var(--danger-fg)]">{error}</p>}
        {avatarUrl && <Button variant="ghost" data-testid="group-avatar-reset" disabled={busy} onClick={() => { void onReset().then(onClose) }}>{t('group.settings.avatarEditor.reset')}</Button>}
      </div>
    </Sheet>
  )
}
