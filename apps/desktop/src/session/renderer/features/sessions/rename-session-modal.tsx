import { messageForUser } from '@/lib/userFacingError'
import { observer } from 'mobx-react-lite';
import { useState } from 'react';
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
import { MAX_SESSION_TITLE_LENGTH } from '@shared/core/sessions/sessions';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { sessionRegistry } from './stores/session-registry';
import { isImeComposing } from '@/lib/ime';

type RenameSessionModalArgs = {
  sessionId: string;
  currentTitle: string;
  /**
   * #6264 别的机器上的会话:标题落在那台机器上,由调用方给出怎么改。缺省 = 本机会话,走 registry。
   * 对话框本身(校验、错误原文、按钮)两边同一个,❌ 给远端另画一个输入框。
   */
  rename?: (title: string) => Promise<unknown>;
  /**
   * #6264 同一个改名框给「别的机器改名」用时换掉标题与字段名(❌ 为机器另画一个输入框)。缺省 = 会话。
   */
  labels?: { title: string; field: string };
};

type Props = BaseModalProps<void> & RenameSessionModalArgs;

/**
 * spec session-graph「会话页菜单只动它点名的那条会话」:标题行写的是会话标题,所以这里改的也是会话标题
 * —— 与侧栏右键「重命名」落到同一个字段。❌ 改任务名:那是用户从没见过的内部 slug,改了标题行纹丝不动。
 */
export const RenameSessionModal = observer(function RenameSessionModal({
  sessionId,
  currentTitle,
  rename,
  labels,
  onSuccess,
  onClose,
}: Props) {
  const { translate } = useSessionMessages();
  const [title, setTitle] = useState(currentTitle);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalized = title.trim();
  const isValid = normalized.length > 0 && normalized !== currentTitle;

  const handleSubmit = async () => {
    if (!isValid || isSubmitting) return;
    setIsSubmitting(true);
    setError(null);
    try {
      if (rename) await rename(normalized);
      else await sessionRegistry.get(sessionId)?.renameSession(sessionId, normalized);
      onSuccess();
    } catch (e) {
      // 可识别的拒绝给对应提示；其他底层报错不原样展示。
      setError(messageForUser(e, { fallback: translate('session.renameFailed'), scope: 'session/rename' }));
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <DialogHeader showCloseButton={false}>
        <DialogTitle>{labels?.title ?? translate('session.renameTitle')}</DialogTitle>
      </DialogHeader>
      <DialogContentArea className="pt-0">
        <FieldGroup>
          <Field>
            <FieldLabel>{labels?.field ?? translate('session.renameNameLabel')}</FieldLabel>
            <Input
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !isImeComposing(e)) void handleSubmit();
              }}
              maxLength={MAX_SESSION_TITLE_LENGTH}
              data-autofocus
              autoFocus
            />
            {error && <p className="text-foreground-destructive mt-1 text-xs">{error}</p>}
          </Field>
        </FieldGroup>
      </DialogContentArea>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {translate('common.cancel')}
        </Button>
        <ConfirmButton onClick={() => void handleSubmit()} disabled={!isValid || isSubmitting}>
          {isSubmitting ? translate('session.renaming') : translate('session.rename')}
        </ConfirmButton>
      </DialogFooter>
    </>
  );
});
