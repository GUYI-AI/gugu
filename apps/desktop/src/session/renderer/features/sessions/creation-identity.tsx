import { lazy, Suspense, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@base-ui/react/button';
import { AgentAvatarPicker } from '@/components/agentsettings/AgentAvatarPicker';
import { agentFaceChoices } from '@/lib/identityFace';
import { bundledPicture, randomFace } from '@/lib/agentAvatar';
import { drawChineseName, drawEnglishName } from './creation-presets';
import { RotateCcw } from '@/lib/icons';
import { useShellStores } from '@/lib/shellStores';
import { isImeComposing } from '@/lib/ime';
import { MAX_SESSION_TITLE_LENGTH } from '@shared/core/sessions/sessions';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { shellPort } from '@renderer/lib/shell-port';
import { toast } from '@renderer/lib/hooks/use-toast';
import type { CreatedSession } from './create-session-modal/use-create-session-callback';

const Tuner = import.meta.env.DEV && !import.meta.env.TEST
  ? lazy(() => import('./creation-tuner'))
  : null;

export function useCreationIdentity(phone = false) {
  const { t, i18n } = useTranslation('agents');
  const { translate } = useSessionMessages();
  const { contacts } = useShellStores();
  const drawName = i18n.language?.startsWith('zh') ? drawChineseName : drawEnglishName;
  const [suggestion, setSuggestion] = useState(drawName);
  const [typed, setTyped] = useState<string>();
  const [bio, setBio] = useState('');
  const [face, setFace] = useState(() => randomFace());
  const [picture, setPicture] = useState<{ file: File; url: string }>();
  useEffect(() => () => { if (picture) URL.revokeObjectURL(picture.url); }, [picture]);
  const name = typed?.trim() || suggestion;
  function redraw() {
    setTyped(undefined);
    const next = drawName();
    setSuggestion(next === name ? drawName() : next);
  }
  async function saveProfile(resolve: () => Promise<string>) {
    const description = bio.trim();
    let id: string | undefined;
    try {
      if (!contacts) throw new Error('Contacts unavailable');
      id = await resolve();
      const file = picture?.file ?? await bundledPicture(agentFaceChoices[face]);
      await contacts.get().uploadAgentAvatar(id, file, description ? { bio: description } : undefined);
    } catch {
      // A failed picture must not discard the introduction or retry agent creation.
      if (description) {
        try {
          if (!contacts || !id) throw new Error('Agent unavailable');
          await contacts.get().updateAgentProfile(id, { bio: description });
        } catch {
          toast({ title: translate('session.creationProfileFailed'), tier: 'warning' });
          return;
        }
      }
      toast({ title: translate('session.creationPictureFailed'), tier: 'warning' });
    }
  }
  function savePicture({ projectId, sessionId }: CreatedSession) {
    return saveProfile(async () => (await shellPort().ensureAgentAddress({ projectId, sessionId })).agentUserId);
  }
  function savePhonePicture(agentId: string) {
    return saveProfile(async () => agentId);
  }
  const editor = (
    <div className="flex w-full min-w-40 max-w-full flex-col items-center gap-[7px]" data-testid="creation-identity">
      <AgentAvatarPicker testId="creation-avatar" phone={phone} face={picture ? undefined : face}
        className="relative grid size-[94px] cursor-pointer place-items-center rounded-full border border-[var(--border)] p-1"
        onFace={index => { setPicture(undefined); setFace(index); }}
        onFile={file => setPicture({ file, url: URL.createObjectURL(file) })}>
        <img src={picture?.url ?? agentFaceChoices[face]} alt="" className="size-[84px] rounded-full object-cover" />
      </AgentAvatarPicker>
      <div className="agent-creation-name flex min-w-0 max-w-full items-center justify-center rounded-2xl border border-transparent ps-[21px] pe-[15px] py-1.5">
        <input aria-label={t('agentName.label', { ns: 'contacts' })} value={typed ?? suggestion} placeholder={suggestion}
          maxLength={MAX_SESSION_TITLE_LENGTH} onChange={event => setTyped(event.target.value)}
          onFocus={event => event.currentTarget.select()}
          onBlur={() => setTyped(typed?.trim() || undefined)}
          onKeyDown={event => {
            event.stopPropagation();
            if (!isImeComposing(event) && event.key === 'Enter') event.currentTarget.blur();
          }}
          className="gg-type-page-title min-w-0 max-w-full bg-transparent text-center text-[var(--fg)] outline-none placeholder:text-current [field-sizing:content]" />
        <Button type="button" aria-label={translate('session.redrawName')} title={translate('session.redrawName')}
          onClick={redraw} className="grid size-7 shrink-0 place-items-center rounded-full text-[var(--muted-fg)] hover:bg-row-hover">
          <RotateCcw size={16} />
        </Button>
      </div>
      <textarea data-testid="creation-bio" rows={1} value={bio}
        aria-label={t('settings.profile.bio')} placeholder={t('settings.profile.bioPlaceholder')}
        onChange={event => setBio(event.currentTarget.value)}
        onKeyDown={event => {
          event.stopPropagation();
          if (!isImeComposing(event) && event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        className="w-full max-w-[360px] max-h-[80px] resize-none rounded-xl border border-[var(--border)] bg-transparent px-3 py-2 text-center text-[length:var(--font-body)] leading-[var(--lh-body)] text-[var(--fg)] outline-none placeholder:text-[var(--faint-fg)] hover:border-[var(--faint-fg)] focus:border-[var(--muted-fg)] [field-sizing:content]" />
    </div>
  );
  const tuner = Tuner ? <Suspense fallback={null}>
    <Tuner />
  </Suspense> : null;
  return { name, editor, savePicture, savePhonePicture, tuner };
}
