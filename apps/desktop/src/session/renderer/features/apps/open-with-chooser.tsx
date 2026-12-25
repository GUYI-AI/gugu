import { useState } from 'react';
import type { BaseModalProps } from '@renderer/lib/modal/modal-provider';
import { Button } from '@renderer/lib/ui/button';
import { Checkbox } from '@renderer/lib/ui/checkbox';
import { ChoiceRow } from '@renderer/lib/ui/choice-row';
import { DialogContentArea, DialogFooter, DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

/** What the person picked: an App's tab, or the built-in editor (`null`); and whether to always. */
type OpenWithChoice = { tabKind: string | null; always: boolean };

type OpenWithChooserArgs = {
  fileName: string;
  candidates: { tabKind: string; tabTitle: string; appName: string; onlyTab: boolean }[];
};

type Props = BaseModalProps<OpenWithChoice> & OpenWithChooserArgs;

/**
 * 「用哪个打开」(真源 §2.4, 主人 09-29): several Apps claim this kind of file in a task, so the
 * person picks — as an operating system asks. The built-in editor is always one of the answers:
 * no install can make a file unopenable. 「始终用它」 remembers the pick for this suffix.
 */
export function OpenWithChooser({ fileName, candidates, onSuccess, onClose }: Props) {
  const { translate } = useSessionMessages();
  const [always, setAlways] = useState(false);
  return (
    <>
      <DialogHeader showCloseButton={false}>
        <DialogTitle>{translate('apps.openWithTitle', { name: fileName })}</DialogTitle>
      </DialogHeader>
      <DialogContentArea>
        {candidates.map((candidate) => (
          <ChoiceRow
            key={candidate.tabKind}
            data-open-with={candidate.tabKind}
            title={candidate.appName}
            {...(candidate.onlyTab ? {} : { description: candidate.tabTitle })}
            onClick={() => onSuccess({ tabKind: candidate.tabKind, always })}
          />
        ))}
        <label className="flex items-center gap-2 pt-1">
          <Checkbox checked={always} onCheckedChange={setAlways} data-testid="open-with-always" />
          {translate('apps.openWithAlways')}
        </label>
      </DialogContentArea>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {translate('common.cancel')}
        </Button>
      </DialogFooter>
    </>
  );
}
