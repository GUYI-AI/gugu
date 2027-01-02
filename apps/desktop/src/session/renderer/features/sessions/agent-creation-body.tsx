import './agent-creation.css';
import { Combobox } from '@gugu/session-ui/react/primitives';
import { edition } from '@gugu/edition/renderer';
import { Buildings } from '@/lib/icons';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { useRef, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import { Illustration } from '@/components/ui/Illustration';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import { focusSessionComposer } from '@renderer/features/sidebar/session-keyboard-nav';
import { translateSessionMessage as t } from '@renderer/localization/locale-store';
import { composerDrafts } from './composer-drafts';
import { sessionComposerDockBandClassName, sessionComposerDockedWidthClassName, sessionComposerChipRowClassName, sessionComposerFrameLiftClassName } from './session-composer-styles';

export type CreationHosts = { primary: HTMLElement | null; access: HTMLElement | null };

const labels = {
  place: 'session.creationPlace', harness: 'session.agentEngine', model: 'composer.model',
  expert: 'expert.tabExperts', role: 'session.position', access: 'composer.access',
} as const;

export function CreationRoleSetting() {
  return edition.account.useManaged() ? <CreationSetting field="role" /> : null;
}

const pickerLayout = { side: 'top', align: 'end', sideOffset: 8, className: 'creation-picker-popup' } as const;

/** The existing picker remains the full-width hit target, including the label. */
export function CreationSetting({ field, missing, children }: { field: keyof typeof labels; missing?: boolean; children?: ReactNode }) {
  const { translate } = useSessionMessages();
  const required = field === 'place' || field === 'harness' || field === 'model';
  const label = translate(labels[field]);
  return (
    <div className="creation-field" data-field={field} data-required={required || undefined} role="group" aria-label={label}>
      <span className="creation-field-label">{label}{required && missing && <span className="creation-required">*</span>}</span>
      {field === 'role' ? <button type="button" disabled title={translate('session.positionPending')}>
        <Buildings aria-hidden />{translate('session.positionEmpty')}
      </button> : children ? (
        <Combobox.Layout.Provider value={pickerLayout}>{children}</Combobox.Layout.Provider>
      ) : <button type="button" disabled>—</button>}
    </div>
  );
}

const FOLDER_STARTERS = ['groupAgent.explainFolder', 'groupAgent.writeProgress', 'groupAgent.summarizeFile'] as const;
const GENERAL_STARTERS = ['groupAgent.research', 'groupAgent.releaseNotes', 'groupAgent.brainstormNames'] as const;

/**
 * A page's own row under the box, about what the box can do; 'pending': not known yet, its place is kept empty.
 * `hidden`: the box holds the person's own words or files (a pressed card's words in it do not count).
 */
export type CreationIntro = { body: ReactNode; hidden?: boolean } | 'pending';

/** Only the starter row follows draft edits. Identity and a page's row under the box own their own visibility. */
const CreationHero = observer(function CreationHero({ title, draftKey, prompts, hasFolder, onFill }: {
  title?: string;
  draftKey: string;
  prompts?: readonly string[];
  hasFolder?: boolean;
  onFill: (prompt: string) => void;
}) {
  const unknown = !prompts && hasFolder === undefined;
  const hidden = unknown || composerDrafts.get(draftKey).trim().length > 0;
  const starters = prompts ?? (hasFolder ? FOLDER_STARTERS : GENERAL_STARTERS).map(key => t(key));
  return (
    <>
      {title && <h1 className="gg-type-page-title text-balance">{title}</h1>}
      <div data-slot="composer-empty-starters" aria-hidden={hidden || undefined}
        className={cn('mt-3 flex flex-wrap justify-center gap-2', hidden && 'invisible')}>
        {starters.map(prompt => (
          <Button key={prompt} variant="secondary" size="sm" className="rounded-[var(--radius-capsule)]"
            onClick={() => onFill(prompt)}>{prompt}</Button>
        ))}
      </div>
    </>
  );
});

/** A single creation surface. The phone carries the title in its back bar; each runtime supplies its pickers and editor. */
export function AgentCreationBody({
  identity, title, draftKey, hasFolder, prompts, intro, notice, controls, children, testId,
}: {
  identity?: ReactNode;
  title?: string;
  draftKey: string;
  /**
   * Whether the new agent gets a folder, as soon as that is known (picked, or the default of the folders already read);
   * undefined: not known yet — the starters wait for it in their own place, ❌ the general ones first (owner: open without a flash).
   */
  hasFolder?: boolean;
  prompts?: readonly string[];
  intro?: CreationIntro;
  notice?: ReactNode;
  controls: ReactNode;
  children?: ReactNode;
  testId: string;
}) {
  const phone = title === undefined;
  const centered = !phone && Boolean(identity);
  const dock = useRef<HTMLDivElement>(null);
  function fill(prompt: string) {
    composerDrafts.set(draftKey, prompt);
    if (dock.current) focusSessionComposer(dock.current);
  }
  const editorClass = creationEditorClass(centered, phone);
  return (
    <section data-testid={testId} className={cn('flex min-h-0 min-w-0 flex-1 flex-col', centered && 'creation-desktop justify-center gap-8 pt-2', phone && 'gg-aw-thread-host gg-aw-create-host')}>
      {phone ? (
        <div className="creation-phone-scroll">
          <div className="flex flex-col items-center text-center" data-testid="agent-watch-create-hero">
            {identity}
          </div>
          <div className="gg-aw-thread-extras">{controls}</div>
        </div>
      ) : (
        <div className={cn('flex min-h-0 items-center justify-center overflow-y-auto px-4', !centered && 'flex-1')}>
          <div className={cn('my-auto flex max-w-full flex-col items-center gap-2 text-center', centered && 'w-full')}>
            {centered && title && <h1 className="sr-only">{title}</h1>}
            {identity ?? <Illustration name="new-task" className="mb-0.5" />}
            {!centered && <CreationHero title={title} draftKey={draftKey} prompts={prompts} hasFolder={hasFolder} onFill={fill} />}
          </div>
        </div>
      )}
      <div className={phone ? 'gg-aw-create-dock' : sessionComposerDockBandClassName}>
        <div ref={dock} className={centered ? 'mx-auto w-full max-w-[610px] [--em-radius-thread:24px]' : sessionComposerDockedWidthClassName} data-testid={`${testId}-composer`}>
          {notice}
          {centered ? (
            <div data-testid="creation-settings" className="agent-creation-settings mb-5">
              {controls}
            </div>
          ) : !phone && <div className={sessionComposerChipRowClassName}>{controls}</div>}
          {children && <div className={editorClass}>{children}</div>}
          {intro && <CreationIntroRow intro={intro} />}
        </div>
      </div>
    </section>
  );
}

/** Keeps its height while not known or hidden, so the form above does not move. */
function CreationIntroRow({ intro }: { intro: CreationIntro }) {
  const own = intro === 'pending' ? undefined : intro;
  const hidden = !own || own.hidden;
  return (
    <div data-slot="creation-intro" aria-hidden={hidden || undefined}
      className={cn('mt-2 flex min-h-[var(--control-h-sm)] justify-center', hidden && 'invisible')}>
      {own?.body}
    </div>
  );
}

function creationEditorClass(centered: boolean, phone: boolean) {
  return centered ? 'agent-creation-editor' : phone ? undefined : sessionComposerFrameLiftClassName;
}
