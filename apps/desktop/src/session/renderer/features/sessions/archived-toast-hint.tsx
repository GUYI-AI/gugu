import { showModal } from '@renderer/lib/modal/modal-provider';
import { translateSessionMessage } from '@renderer/localization/locale-store';

const LINK = '\u0000';

export function ArchivedToastHint() {
  const parts = translateSessionMessage('session.archivedToastHint', { link: LINK }).split(LINK);
  if (parts.length !== 2) throw new Error('task.archivedToastHint must hold exactly one {link}');
  return (
    <>
      {parts[0]}
      <button
        type="button"
        className="cursor-pointer underline underline-offset-2 hover:text-foreground"
        data-archived-toast-history=""
        onClick={() => showModal('restoreImportModal', {})}
      >
        {translateSessionMessage('sessionImport.restoreOrImport')}
      </button>
      {parts[1]}
    </>
  );
}
