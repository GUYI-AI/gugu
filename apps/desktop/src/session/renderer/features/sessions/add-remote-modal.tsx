import { ComboboxPopover } from '@gugu/session-ui/react/components';
import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import {
  getProjectSettingsStore,
  getGitRepositoryStore,
} from '@renderer/features/projects/stores/project-selectors';
import { useGitHubRepositoryOwnerSelect } from '@renderer/lib/hooks/useGithubRepositoryOwners';
import { rpc } from '@renderer/lib/ipc';
import { type BaseModalProps } from '@renderer/lib/modal/modal-provider';
import { Button } from '@renderer/lib/ui/button';
import { ConfirmButton } from '@renderer/lib/ui/confirm-button';
import {
  DialogContentArea,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@renderer/lib/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@renderer/lib/ui/field';
import { Input } from '@renderer/lib/ui/input';
import { Label } from '@renderer/lib/ui/label';
import { ModalLayout } from '@renderer/lib/ui/modal-layout';
import { RadioGroup, RadioGroupItem } from '@renderer/lib/ui/radio-group';
import { ToggleGroup, ToggleGroupItem } from '@renderer/lib/ui/toggle-group';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { Unknown } from '@/components/ui/Unknown';
import { refreshFailure } from '@/lib/replica';
import { ReadFailedLine } from '@renderer/lib/ui/read-failed-line';

type AddRemoteModalArgs = {
  projectId: string;
  projectName: string;
  branchName: string;
  workspaceId: string;
};

type Props = BaseModalProps<void> & AddRemoteModalArgs;
type Tab = 'create' | 'link';

function toErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.length > 0) return error;
  if (error instanceof Error && error.message.length > 0) return error.message;
  return fallback;
}

export const AddRemoteModal = observer(function AddRemoteModal({
  projectId,
  projectName,
  workspaceId,
  branchName,
  onSuccess,
  onClose,
}: Props) {
  const { translate } = useSessionMessages();
  const [tab, setTab] = useState<Tab>('create');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [repositoryName, setRepositoryName] = useState(projectName);
  const [visibility, setVisibility] = useState<'public' | 'private'>('private');
  const [url, setUrl] = useState('');

  const settingsStore = getProjectSettingsStore(projectId);
  const rawGitHubAccountId = settingsStore?.settings?.githubAccountId ?? null;
  const githubAccountId =
    typeof rawGitHubAccountId === 'string' && rawGitHubAccountId.trim().length > 0
      ? rawGitHubAccountId.trim()
      : null;
  const settingsError = settingsStore?.pageData.error ?? null;
  const settingsLoading =
    !!settingsStore && settingsStore.pageData.data === null && settingsError === null;

  const { owners, owner, retry: retryOwners, handleOwnerChange } = useGitHubRepositoryOwnerSelect(githubAccountId);
  const ownersFailure = refreshFailure(owners);
  const selectedRemote = getGitRepositoryStore(projectId)?.pushRemote.name ?? 'origin';
  const canSubmitCreateRepository =
    githubAccountId !== null &&
    !settingsLoading &&
    !settingsError &&
    owners.state === 'value' &&
    repositoryName.trim().length > 0 &&
    !!owner;
  const isValid = tab === 'create' ? canSubmitCreateRepository : url.trim().length > 0;

  const handleSubmit = async () => {
    setIsSubmitting(true);
    setError(null);

    try {
      if (tab === 'create') {
        if (!githubAccountId) {
          setError(translate('remote.selectGitHubAccount'));
          return;
        }
        if (!owner) {
          setError(translate('remote.noOwner'));
          return;
        }

        const result = await rpc.github.createRepository({
          name: repositoryName.trim(),
          owner: owner.value,
          isPrivate: visibility === 'private',
          accountId: githubAccountId,
        });

        if (!result.success) {
          setError(result.error ?? translate('remote.createFailed'));
          return;
        }

        if (!result.repoUrl) {
          setError(translate('remote.noRepositoryUrl'));
          return;
        }

        const addRemoteResult = await rpc.gitRepository.addRemote(
          projectId,
          selectedRemote,
          result.repoUrl
        );

        if (!addRemoteResult.success) {
          setError(toErrorMessage(addRemoteResult.error, translate('remote.addFailed')));
          return;
        }
      } else {
        const addRemoteResult = await rpc.gitRepository.addRemote(
          projectId,
          selectedRemote,
          url.trim()
        );

        if (!addRemoteResult.success) {
          setError(toErrorMessage(addRemoteResult.error, translate('remote.addFailed')));
          return;
        }
      }

      const fetchResult = await rpc.gitRepository.fetch(projectId);
      if (!fetchResult.success) {
        setError(toErrorMessage(fetchResult.error, translate('remote.fetchFailed')));
        return;
      }

      const publishResult = await rpc.gitRepository.publishBranch(
        projectId,
        branchName,
        selectedRemote,
        workspaceId
      );
      if (!publishResult.success) {
        if (publishResult.error.type === 'rejected') {
          const repositoryStore = getGitRepositoryStore(projectId);
          repositoryStore?.refreshLocal();
          repositoryStore?.refreshRemote();
          setError(translate('remote.hasCommits'));
          return;
        }
        setError(toErrorMessage(publishResult.error, translate('remote.publishFailed')));
        return;
      }

      const repositoryStore = getGitRepositoryStore(projectId);
      repositoryStore?.refreshLocal();
      repositoryStore?.refreshRemote();
      onSuccess();
    } catch (e) {
      setError(toErrorMessage(e, translate('remote.failed')));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <ModalLayout
      header={
        <DialogHeader>
          <DialogTitle>{translate('remote.addRemote')}</DialogTitle>
        </DialogHeader>
      }
      footer={
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{translate('common.cancel')}</Button>
          <ConfirmButton onClick={() => void handleSubmit()} disabled={!isValid || isSubmitting}>
            {translate(
              isSubmitting
                ? 'remote.adding'
                : tab === 'create'
                  ? 'remote.createAndPublish'
                  : 'remote.linkAndPublish'
            )}
          </ConfirmButton>
        </DialogFooter>
      }
    >
      <DialogContentArea className="gap-4">
        <ToggleGroup
          className="w-full"
          value={[tab]}
          onValueChange={([v]) => {
            if (v) setTab(v as Tab);
          }}
        >
          <ToggleGroupItem className="flex-1" value="create">
            {translate('remote.createRepository')}
          </ToggleGroupItem>
          <ToggleGroupItem className="flex-1" value="link">
            {translate('remote.linkExisting')}
          </ToggleGroupItem>
        </ToggleGroup>

        {tab === 'create' && (
          <FieldGroup>
            <Field>
              <FieldLabel>{translate('remote.repositoryName')}</FieldLabel>
              <Input
                autoFocus
                value={repositoryName}
                onChange={(e) => setRepositoryName(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>{translate('remote.owner')}</FieldLabel>
              {owners.state === 'value' ? (
                <ComboboxPopover
                  appearance="input"
                  className="w-full min-w-0"
                  items={owners.value}
                  value={owner?.value}
                  itemToKey={item => item.value}
                  itemToLabel={item => item.label}
                  renderTrigger={() => owner?.label}
                  renderItem={item => item.label}
                  triggerTitle={() => owner?.label ?? translate('remote.owner')}
                  searchPlaceholder={translate('common.search')}
                  onValueChange={key => {
                    const selected = owners.value.find(item => item.value === key);
                    if (selected) handleOwnerChange(selected);
                  }}
                />
              ) : githubAccountId !== null && owners.state === 'unknown' ? (
                <Unknown className="h-8 w-full [:root[data-phone-root]_&]:h-11" />
              ) : (
                // No account to list owners of, or they could not be read: the field is there, nothing to choose.
                <div className="h-8 w-full rounded-md border border-border opacity-50 [:root[data-phone-root]_&]:h-11" aria-disabled="true" />
              )}
              {githubAccountId === null && !settingsLoading && !settingsError && (
                <p className="text-foreground-muted text-xs">
                  {translate('remote.selectGitHubAccount')}
                </p>
              )}
              {settingsError && <p className="text-foreground-destructive text-xs">{settingsError}</p>}
              {/* Unreadable, or read before and its re-read failed (the owners read before stay offered). */}
              {ownersFailure && (
                <ReadFailedLine message={ownersFailure.message} onRetry={retryOwners} />
              )}
            </Field>
            <Field>
              <FieldLabel>{translate('remote.visibility')}</FieldLabel>
              <RadioGroup
                value={visibility}
                onValueChange={(v) => setVisibility(v as 'public' | 'private')}
              >
                <Label className="flex cursor-pointer items-center gap-3 font-normal">
                  <RadioGroupItem value="private" />
                  {translate('remote.private')}
                </Label>
                <Label className="flex cursor-pointer items-center gap-3 font-normal">
                  <RadioGroupItem value="public" />
                  {translate('remote.public')}
                </Label>
              </RadioGroup>
            </Field>
          </FieldGroup>
        )}

        {tab === 'link' && (
          <FieldGroup>
            <Field>
              <FieldLabel>{translate('remote.remoteUrl')}</FieldLabel>
              <Input
                autoFocus
                // ❌ 不进翻译目录：这是一条示例 remote URL，两种语言下逐字相同。
                placeholder="https://git.example.com/owner/repo.git"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </Field>
          </FieldGroup>
        )}

        {error && <p role="alert" className="text-foreground-destructive">{error}</p>}
      </DialogContentArea>
    </ModalLayout>
  );
});
