// The pull request composer in the changes panel. Layout and interaction follow Orca's "New PR" composer
// (stablyai/orca, MIT; rewritten with Gugu's components): inline fields, Draft / Stop beside the heading, one wide
// primary button, and "Create" drafts first when nothing was written.
import type { GitBranchRef } from '@gugu/session-core/git';
import { observer } from 'mobx-react-lite';
import { useEffect, useMemo, type ReactNode } from 'react';
import { ChevronDown, GitBranch, GitPullRequest, Sparkles, Square, TriangleAlert } from '@/lib/icons';
import { useReplica, valueOf } from '@/lib/replica';
import { Unknown } from '@/components/ui/Unknown';
import { getGitRepositoryStore } from '@renderer/features/projects/stores/project-selectors';
import { prErrorText } from '@renderer/features/sessions/diff-view/pr-error-text';
import { useLocalBranches } from '@renderer/features/sessions/diff-view/changes-panel/local-branch';
import { pullRequestDraftable, type PrComposerStore } from '@renderer/features/sessions/diff-view/stores/pr-composer-store';
import { composerOwnTierAgentName } from '@renderer/features/sessions/session-config/use-composer-model-options';
import { useSessionViewContext, useWorkspaceId, useWorkspaceSurface } from '@renderer/features/sessions/session-view-context';
import { getSessionPageStore } from '@renderer/features/sessions/stores/session-selectors';
import { workspaceBackend, workspaceRpc } from '@renderer/features/sessions/workspace-backend/workspace-backend';
import { ProjectBranchSelector } from '@renderer/lib/components/project-branch-selector';
import { RemoteSelectContent } from '@renderer/lib/components/remote-select-content';
import { rpc } from '@renderer/lib/ipc';
import { agentsMetadata } from '@renderer/lib/stores/agent-replicas';
import { Button } from '@renderer/lib/ui/button';
import { Checkbox } from '@renderer/lib/ui/checkbox';
import { ConfirmButton } from '@renderer/lib/ui/confirm-button';
import { ComboboxTrigger, ComboboxValue } from '@renderer/lib/ui/combobox';
import { Input } from '@renderer/lib/ui/input';
import { Select, SelectTrigger } from '@renderer/lib/ui/select';
import { SplitButton } from '@renderer/lib/ui/split-button';
import { Textarea } from '@renderer/lib/ui/textarea';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import type { PullRequestDraft, PullRequestDraftError } from '@shared/core/pull-requests/pull-request-draft';
import { parseRepositoryRef } from '@shared/repository-ref';
import { formatPushErrorDetail } from '../../../../utils';
import { resolveInitialBaseBranch } from './base-branch';
import { getTargetRemotes, resolveCreatePrTargetRemote } from './target-remote';

/** `feat/add-pr-composer` → `Add pr composer`. */
function titleFromBranch(branch: string): string {
  const words = (branch.split('/').pop() ?? branch).replace(/[-_]+/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : branch;
}

/** What the title field shows while nothing was typed: the last commit says more about the change than the branch name. */
function useSuggestedTitle(branchName: string): string {
  return useLocalBranches()?.lastCommit?.subject || titleFromBranch(branchName);
}

/** AI is not available to this session: creating goes on with what the fields hold. */
const NOTHING_TO_DRAFT_WITH: ReadonlySet<string> = new Set(['unsupported_harness', 'platform_no_model']);

/** Where the pull request goes: the target repository and base branch, and whether the branch has to be pushed. */
function usePrTarget(composer: PrComposerStore, projectId: string, repositoryUrl: string, branchName: string) {
  const repo = getGitRepositoryStore(projectId);
  const isOnRemote = repo?.isBranchOnRemote(branchName) ?? false;
  const aheadCount = repo?.getBranchDivergence(branchName)?.ahead ?? 0;
  const projectRemoteName = repo?.baseRemote.name ?? 'origin';
  const fallbackRepository = useMemo(() => parseRepositoryRef(repositoryUrl), [repositoryUrl]);
  const targetRemotes = useMemo(
    () => (fallbackRepository ? getTargetRemotes(repo?.remotes ?? [], { host: fallbackRepository.host }) : []),
    [fallbackRepository, repo?.remotes]
  );
  const targetRemote = resolveCreatePrTargetRemote({
    options: targetRemotes,
    projectRemoteName,
    selectedRemoteName: composer.targetRemoteName ?? undefined,
    fallbackRepositoryUrl: repositoryUrl,
  });
  const base: GitBranchRef | undefined =
    composer.baseOverride ??
    resolveInitialBaseBranch(
      repo?.remoteBranches ?? [],
      undefined,
      repo?.defaultBranch,
      targetRemote?.remote.name ?? projectRemoteName
    );
  return {
    isOnRemote,
    needsPush: !isOnRemote || aheadCount > 0,
    pushRemote: repo?.pushRemote,
    targetRemotes,
    targetRemote,
    targetRepositoryUrl: targetRemote?.repository.repositoryUrl ?? fallbackRepository?.repositoryUrl ?? null,
    base,
  };
}

type CreateOutcome = Parameters<ReturnType<PrComposerStore['startCreating']>>[0];

/** Pushes first when asked, then opens the pull request. */
async function openPullRequest(input: {
  projectId: string;
  workspaceId: string;
  push: boolean;
  pushRemote: { name: string; url: string } | undefined;
  repositoryUrl: string;
  branchName: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
  translate: Translate;
}): Promise<CreateOutcome> {
  const { projectId, workspaceId, pushRemote, branchName, translate } = input;
  if (input.push) {
    const pushed = await workspaceRpc(projectId).gitWorktree.push(projectId, workspaceId, pushRemote?.name ?? 'origin');
    if (!pushed.success) {
      log.error('Failed to push branch:', pushed.error);
      return { error: formatPushErrorDetail(pushed.error, translate) };
    }
  }
  const baseRepository = parseRepositoryRef(input.repositoryUrl);
  const headRepository = pushRemote?.url ? parseRepositoryRef(pushRemote.url) : null;
  const head =
    baseRepository && headRepository && headRepository.repositoryUrl !== baseRepository.repositoryUrl
      ? `${headRepository.owner}:${branchName}`
      : branchName;
  const result = await rpc.pullRequests.createPullRequest(projectId, {
    repositoryUrl: input.repositoryUrl,
    headRepositoryUrl: headRepository?.repositoryUrl,
    head,
    base: input.base,
    title: input.title,
    body: input.body.trim() || undefined,
    draft: input.draft,
  });
  return result.success ? { created: result.data } : { error: prErrorText(result.error) };
}

/** Why "Create" cannot be pressed, in the order a person would fix it. */
function blockedReason(
  { targetRepositoryUrl, base }: { targetRepositoryUrl: string | null; base: GitBranchRef | undefined },
  branchName: string,
  title: string,
  translate: Translate
): string | null {
  if (!targetRepositoryUrl) return translate('pr.noGitHubRemote');
  if (!base) return translate('pr.selectBaseFirst');
  if (base.branch === branchName) return translate('pr.composer.sameBase');
  return title.trim() ? null : translate('pr.composer.needTitle');
}

export const PrComposer = observer(function PrComposer({
  composer,
  repositoryUrl,
  branchName,
}: {
  composer: PrComposerStore;
  repositoryUrl: string;
  branchName: string;
}) {
  const { translate } = useSessionMessages();
  const { projectId, sessionId } = useSessionViewContext();
  const workspaceId = useWorkspaceId();
  const { diffView } = useWorkspaceSurface();
  const target = usePrTarget(composer, projectId, repositoryUrl, branchName);
  const { base } = target;

  const drafting = composer.requestId !== null;
  const suggestedTitle = useSuggestedTitle(branchName);
  const title = composer.title ?? suggestedTitle;
  const sameBase = base?.branch === branchName;
  const blocked = blockedReason(target, branchName, title, translate);

  useEffect(() => composer.follow(branchName), [composer, branchName]);

  // Some harnesses cannot answer without tools; their sessions get no "Generate".
  const session = getSessionPageStore(projectId, sessionId)?.data;
  const draftable = valueOf(useReplica(
    pullRequestDraftable,
    session ? [projectId, sessionId, session.providerId, session.model ?? '', session.customModel?.connectionId ?? ''] : null,
  )) === true;

  const draft = () => {
    if (!base) return Promise.resolve(null);
    // A written description is tall: sections with nothing in them fold, so the note and "Create" stay in view.
    diffView?.changesView.showPrComposer();
    return composer.draft({ projectId, workspaceId, sessionId, base });
  };

  const requested = draftable && composer.draftRequested && Boolean(base) && !sameBase;
  useEffect(() => {
    // Once per request: `draft` is new on every render.
    if (requested) void draft();
  }, [requested]);

  // Nothing typed and nothing drafted yet: "Create" writes it first. A failed or stopped draft ends that press, with
  // its reason shown; the next one creates with what the fields hold. null = do not create.
  const content = async () => {
    const typed = { title: title.trim(), body: composer.body };
    if (!draftable || composer.title !== null || composer.body || composer.draftError || composer.draftStopped) return typed;
    const written = await draft();
    if (!written) return null;
    if ('title' in written) return written;
    return NOTHING_TO_DRAFT_WITH.has(written.type) ? typed : null;
  };

  const create = async (push: boolean) => {
    if (blocked || !base || !target.targetRepositoryUrl) return;
    const written = await content();
    if (!written) return;
    const finish = composer.startCreating();
    let outcome: CreateOutcome = null;
    try {
      outcome = await openPullRequest({
        projectId,
        workspaceId,
        push,
        pushRemote: target.pushRemote,
        repositoryUrl: target.targetRepositoryUrl,
        branchName,
        base: base.branch,
        title: written.title,
        body: written.body,
        draft: composer.asDraft,
        translate,
      });
    } finally {
      finish(outcome);
    }
  };

  if (composer.created) {
    return (
      <div className="shrink-0 border-t border-border px-3 py-2 text-xs">
        <a className="text-foreground underline" href={composer.created.url} target="_blank" rel="noreferrer">
          {translate('pr.composer.created', { number: composer.created.number })}
        </a>
      </div>
    );
  }

  return (
    <div className="flex shrink-0 flex-col gap-2 border-t border-border px-3 py-2" data-testid="pr-composer" data-confirm-scope>
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1 text-xs font-medium">
          <GitPullRequest className="size-3.5 shrink-0 text-foreground-muted" />
          {translate('pr.composer.heading')}
        </span>
        {drafting ? (
          <Button variant="ghost" size="xs" onClick={() => composer.stopDraft(projectId)}>
            <Square className="size-3" />
            {translate('pr.composer.stop')}
          </Button>
        ) : draftable && (
          <Button variant="outline" size="xs" disabled={!base || sameBase || composer.creating} onClick={() => void draft()}>
            <Sparkles className="size-3" />
            {translate('pr.composer.draft')}
          </Button>
        )}
      </div>

      {drafting ? (
        <DraftingPlaceholder label={translate('pr.composer.drafting')} />
      ) : (
        <>
          <Input
            aria-label={translate('pr.title')}
            placeholder={translate('pr.titlePlaceholder')}
            className="text-xs font-medium"
            value={title}
            disabled={composer.creating}
            onChange={(event) => composer.setTitle(event.target.value)}
          />
          <Textarea
            aria-label={translate('pr.description')}
            placeholder={translate('pr.composer.descriptionPlaceholder')}
            className="max-h-60 min-h-28 resize-y text-xs"
            rows={6}
            value={composer.body}
            disabled={composer.creating}
            onChange={(event) => composer.setBody(event.target.value)}
          />
          <DraftNote composer={composer} />
        </>
      )}

      {/* A draft is written against this target, and "Create" sends it there: it cannot change in between. */}
      <fieldset className="min-w-0 disabled:opacity-60" disabled={drafting || composer.creating}>
        <TargetFields composer={composer} target={target} projectId={projectId} branchName={branchName} />
      </fieldset>

      <label className="flex cursor-pointer items-center gap-2 px-1 text-xs">
        <Checkbox checked={composer.asDraft} onCheckedChange={(checked) => composer.setAsDraft(checked)} />
        {translate('pr.asDraft')}
      </label>

      {composer.createError && <Problem>{`${translate('pr.createFailed')}: ${composer.createError}`}</Problem>}

      <CreateButton
        composer={composer}
        needsPush={target.needsPush}
        isOnRemote={target.isOnRemote}
        disabled={drafting || composer.creating || blocked !== null}
        onCreate={(push) => void create(push)}
      />
      {blocked && <p className="text-xs text-foreground-passive">{blocked}</p>}
    </div>
  );
});

/** Who wrote the draft and what it did not read, or why there is none. */
const DraftNote = observer(function DraftNote({ composer }: { composer: PrComposerStore }) {
  const { translate } = useSessionMessages();
  const { projectId } = useSessionViewContext();
  const { machine } = workspaceBackend(projectId);
  const agents = useReplica(agentsMetadata, [machine.kind === 'remote' ? machine.deviceId : null]);
  const { drafted, draftError } = composer;
  if (draftError) return <Problem>{draftErrorText(draftError, translate)}</Problem>;
  if (!drafted) return null;
  const name = draftedBy(drafted.drafter, agents.state === 'value' ? agents.value : null, translate('pr.composer.guguModel'));
  const parts = drafted.cut.map((part) => translate(`pr.composer.cut.${part}`)).join(translate('pr.composer.cut.separator'));
  return (
    <p className="text-xs text-foreground-passive">
      {translate('pr.composer.draftedBy', { name })}
      {parts && ` ${translate('pr.composer.cut', { parts })}`}
    </p>
  );
});

const TargetFields = observer(function TargetFields({
  composer,
  target,
  projectId,
  branchName,
}: {
  composer: PrComposerStore;
  target: ReturnType<typeof usePrTarget>;
  projectId: string;
  branchName: string;
}) {
  const { translate } = useSessionMessages();
  const { targetRemote, targetRemotes } = target;
  return (
    <div className="flex flex-col gap-1 text-xs">
      <ProjectBranchSelector
        projectId={projectId}
        value={target.base}
        onValueChange={(next) => composer.setBase(next)}
        remoteOnly
        remoteName={targetRemote?.remote.name}
        branchLabelRemote="short"
        trigger={
          <ComboboxTrigger className="hover:bg-row-hover flex w-full items-center gap-1 rounded-sm px-1 py-1 text-left outline-none">
            <span className="shrink-0 text-foreground-passive">{translate('pr.baseBranch')}</span>
            <GitBranch className="size-3.5 shrink-0 text-foreground-muted" />
            <span className="min-w-0 flex-1 truncate">
              <ComboboxValue placeholder={translate('pr.baseBranchPlaceholder')} />
            </span>
            <ChevronDown className="size-3.5 shrink-0 text-foreground-muted" />
          </ComboboxTrigger>
        }
      />
      {targetRemotes.length > 1 && targetRemote && (
        <Select
          value={targetRemote.remote.name}
          onValueChange={(name: string | null) => {
            if (name) composer.setTargetRemote(name);
          }}
        >
          <SelectTrigger
            showChevron={false}
            className="hover:bg-row-hover flex w-full items-center gap-1 rounded-sm border-0 px-1 py-1 text-xs"
          >
            <span className="shrink-0 text-foreground-passive">{translate('pr.target')}</span>
            <span className="min-w-0 flex-1 truncate text-left">{targetRemote.remote.name}</span>
            <ChevronDown className="size-3.5 shrink-0 text-foreground-muted" />
          </SelectTrigger>
          <RemoteSelectContent remotes={targetRemotes.map(({ remote }) => remote)} />
        </Select>
      )}
      <span className="truncate px-1 text-foreground-passive">{translate('pr.composer.fromBranch', { branch: branchName })}</span>
    </div>
  );
});

/** The one wide primary button; a pushed branch with commits still to push can also be created without them. */
const CreateButton = observer(function CreateButton({
  composer,
  needsPush,
  isOnRemote,
  disabled,
  onCreate,
}: {
  composer: PrComposerStore;
  needsPush: boolean;
  isOnRemote: boolean;
  disabled: boolean;
  onCreate: (push: boolean) => void;
}) {
  const { translate } = useSessionMessages();
  const createLabel = translate(composer.asDraft ? 'pr.createDraftShort' : 'pr.create');
  if (!needsPush) {
    return (
      <ConfirmButton size="sm" className="w-full" disabled={disabled} onClick={() => onCreate(false)}>
        {composer.creating ? translate('pr.creating') : createLabel}
      </ConfirmButton>
    );
  }
  return (
    <SplitButton
      size="sm"
      className="w-full"
      loading={composer.creating}
      loadingLabel={translate('pr.creating')}
      disabled={disabled}
      actions={[
        {
          value: 'push-and-create',
          label: translate(composer.asDraft ? 'pr.pushAndCreateDraft' : 'pr.pushAndCreate'),
          action: () => onCreate(true),
        },
        ...(isOnRemote ? [{ value: 'create-only', label: createLabel, description: translate('pr.createOnlyHint'), action: () => onCreate(false) }] : []),
      ]}
    />
  );
});

function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-1 text-xs whitespace-pre-wrap text-foreground-destructive [overflow-wrap:anywhere]">
      <TriangleAlert className="mt-px size-3 shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** The shape the fields will take, while the model writes. */
function DraftingPlaceholder({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-2" role="status" aria-label={label}>
      <div className="flex h-8 items-center rounded-md border border-border px-2">
        <Unknown className="h-2 w-3/5" />
      </div>
      <div className="flex min-h-28 flex-col gap-2 rounded-md border border-border p-2">
        <Unknown className="h-2 w-11/12" />
        <Unknown className="h-2 w-4/5" />
        <Unknown className="h-2 w-5/6" />
        <Unknown className="h-2 w-2/5" />
        <span className="mt-auto text-xs text-foreground-passive">{label}</span>
      </div>
    </div>
  );
}

type Translate = ReturnType<typeof useSessionMessages>['translate'];

function draftedBy(
  drafter: PullRequestDraft['drafter'],
  agents: readonly { id: string; name?: string }[] | null,
  guguModel: string
): string {
  const who = drafter.providerId ? composerOwnTierAgentName(agents, drafter.providerId) : drafter.connection ?? guguModel;
  return drafter.model ? `${who} · ${drafter.model}` : who;
}

function draftErrorText(error: PullRequestDraftError, translate: Translate): string {
  if (error.type === 'cancelled') return '';
  return translate(`pr.draft.${error.type}`);
}
