import { useState } from 'react';
import type { CustomModelConnection } from '@gugu/session-core/models/custom-model';
import { CustomModelDialog } from './CustomModelDialog';
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme';
import { useTheme } from '@/store/theme';
import { LibraryHostProvider, LOCAL_LIBRARY_HOST } from '@renderer/features/library/library-host';

/** The same channel form, one at a time. Closing keeps every remaining candidate for later. */
export function ModelImportDialog({ connections, onClose }: {
  connections: readonly CustomModelConnection[];
  onClose: () => void;
}) {
  const { theme } = useTheme();
  const [index, setIndex] = useState(0);
  const connection = connections[index];
  const next = () => { if (index + 1 < connections.length) setIndex(index + 1); else onClose(); };
  return connection && <SessionUiTheme theme={theme} skin><LibraryHostProvider value={LOCAL_LIBRARY_HOST}><CustomModelDialog key={connection.id} machine={null} connection={connection} manageCatalog
    onClose={onClose} onSaved={next}
    importProgress={connections.length > 1 ? { index, total: connections.length, onSkip: next } : undefined} /></LibraryHostProvider></SessionUiTheme>;
}
