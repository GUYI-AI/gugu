import type { GitBranchRef } from '@gugu/session-core/git';
import { observer } from 'mobx-react-lite';
import { useRef, useState } from 'react';
import { ChevronDown, GitBranch, Plus } from '@/lib/icons';
import { isImeComposing } from '@/lib/ime';
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';
import { notify } from '@/lib/notices';
import { menuRowClassName } from '@/components/ui/Menu';
import { BranchSelector } from '@renderer/lib/components/branch-selector';
import { Button } from '@renderer/lib/ui/button';
import { ComboboxTrigger } from '@renderer/lib/ui/combobox';
import { Input } from '@renderer/lib/ui/input';
import { Popover, PopoverContent, PopoverTitle } from '@renderer/lib/ui/popover';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { branchNameOf, isBranchName, type LocalBranches } from './local-branch';

/** The branch name at the foot of the page: opens the list to switch, or to start a new one. */
export const BranchSwitcher = observer(function BranchSwitcher({
  branches,
  remoteBranches,
  label,
  title,
}: {
  branches: LocalBranches;
  remoteBranches: readonly GitBranchRef[];
  label: React.ReactNode;
  title: string;
}) {
  const { translate } = useSessionMessages();
  const anchor = useRef<HTMLButtonElement>(null);
  /** The new branch's name as typed so far; null = not asking. */
  const [naming, setNaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (work: Promise<string | null>) => {
    setBusy(true);
    try {
      const problem = await work;
      if (problem) notify({ title: problem, tier: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const all: GitBranchRef[] = [...branches.local.map((branch) => ({ type: 'local' as const, branch })), ...remoteBranches];
  return (
    <>
      <BranchSelector
        branches={all}
        value={branches.current ? { type: 'local', branch: branches.current } : undefined}
        onValueChange={(next) => {
          if (next.branch !== branches.current) void run(branches.switchTo(next.branch));
        }}
        localOnly={remoteBranches.length === 0}
        side="top"
        contentClassName="w-72 [&_[data-slot=input-group-control]]:pl-4"
        footer={(query, close) => {
          const name = branchNameOf(query.trim());
          const known = all.some((branch) => branch.branch === name);
          return (
            <button
              type="button"
              className={`${menuRowClassName} w-full`}
              onClick={() => {
                close();
                if (name && !known && isBranchName(name)) void run(branches.create(name));
                else setNaming(name);
              }}
            >
              <Plus className="size-4 shrink-0 text-foreground-muted" />
              <span className="truncate">
                {name && !known && isBranchName(name) ? translate('git.createBranchNamed', { name }) : translate('git.createBranch')}
              </span>
            </button>
          );
        }}
        trigger={
          <ComboboxTrigger
            ref={anchor}
            title={title}
            disabled={busy}
            className="-ml-2 flex h-6 min-w-0 items-center gap-2 rounded-md px-2 outline-none hover:bg-row-hover hover:text-foreground active:bg-row-press data-popup-open:bg-row-selected data-popup-open:text-foreground"
          >
            {busy ? <LoadingIndicator size="inline" /> : <GitBranch className="size-3 shrink-0" />}
            {label}
            <ChevronDown className="-ml-1 size-3 shrink-0" />
          </ComboboxTrigger>
        }
      />
      <Popover open={naming !== null} onOpenChange={(next) => { if (!next) setNaming(null); }}>
        <PopoverContent anchor={anchor} side="top" align="start" sideOffset={6} className="w-72 gap-3">
          <NewBranch branches={branches} typed={naming ?? ''} close={() => setNaming(null)} create={(name) => void run(branches.create(name))} />
        </PopoverContent>
      </Popover>
    </>
  );
});

function NewBranch({ branches, typed, close, create }: { branches: LocalBranches; typed: string; close: () => void; create: (name: string) => void }) {
  const { translate } = useSessionMessages();
  const [name, setName] = useState(typed);
  const problem = !name ? null
    : branches.local.includes(name) ? translate('git.branchExists')
    : !isBranchName(name) ? translate('git.branchNameInvalid')
    : null;
  const submit = () => {
    if (!name || problem) return;
    close();
    create(name);
  };
  return (
    <>
      <PopoverTitle>{translate('git.createBranch')}</PopoverTitle>
      <div className="flex flex-col gap-2">
        <Input
          autoFocus
          aria-label={translate('git.branchName')}
          placeholder={translate('git.branchName')}
          aria-invalid={problem ? true : undefined}
          value={name}
          onChange={(event) => setName(branchNameOf(event.target.value))}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !isImeComposing(event)) submit();
          }}
        />
        <p className={problem ? 'text-xs text-foreground-destructive' : 'text-xs text-foreground-muted'}>
          {problem ?? translate('git.createBranchHint', { branch: branches.current ?? '' })}
        </p>
      </div>
      <div className="flex justify-end">
        <Button size="sm" disabled={!name || problem !== null} onClick={submit}>{translate('git.create')}</Button>
      </div>
    </>
  );
}
