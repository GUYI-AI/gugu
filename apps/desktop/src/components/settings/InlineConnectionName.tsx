import { useEffect, useRef, useState } from 'react';
import { Input } from '@renderer/lib/ui/input';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

/** An account's name; Rename in the row's ••• turns it into a field in place (Enter saves, Escape leaves it). */
export function InlineConnectionName({ name, busy, editing, setEditing, onRename }: {
  name: string; busy: boolean; editing: boolean; setEditing: (editing: boolean) => void; onRename: (name: string) => Promise<void>;
}) {
  const { translate } = useSessionMessages();
  const [draft, setDraft] = useState(name);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (editing) { setDraft(name); input.current?.focus(); input.current?.select(); } }, [editing, name]);
  const save = async () => {
    if (saving || !draft.trim()) return;
    if (draft.trim() === name) { setEditing(false); return; }
    setSaving(true);
    try { await onRename(draft.trim()); setEditing(false); }
    catch { /* The provider's existing error line retains the failure; the draft stays editable. */ }
    finally { setSaving(false); }
  };
  if (editing) return <Input ref={input} value={draft} maxLength={80} disabled={busy || saving} className="h-8 w-40"
    aria-label={translate('session.rename')} onChange={event => setDraft(event.target.value)} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); setEditing(false); }
      else if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void save(); }
    }} />;
  return <span className="gg-model-name truncate" title={name}>{name}</span>;
}
