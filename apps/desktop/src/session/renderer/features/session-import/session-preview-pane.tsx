import { refreshFailure, useReplica } from '@/lib/replica';
import { Unknown } from '@/components/ui/Unknown';
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import {
  LOCAL_SESSION_ENGINE_LABEL,
  type LocalSessionRow,
  type LocalSessionTurn,
} from '@shared/core/session-import/session-import';
import { sessionImportPreview, type SessionImportSource } from './import-source';

// @@@sessionpage 导入本机会话 (spec session-page-import)：选中一条后的确认视图。
// 列表那一行只有标题（来自文件头部），光看标题分不清「哪一条」——尤其是同一个项目里
// 反复开的会话。这里只读有界首尾片段；只有原件完整落在窗口内时才给出总轮数。

// Only presentation directives in assistant output. User text and embedded examples stay literal.
function previewText({ role, content }: LocalSessionTurn) {
  if (role === 'user') return content;
  return content.replace(/^\[(?:STATUS|COMPLETE)\]\s+/, '')
    .replace(/^::browser-complete\{title="([^"\n]+)"\}\s*$/, '$1');
}

function Conversation({ turns }: { turns: LocalSessionTurn[] }) {
  const { translate } = useSessionMessages();
  return turns.map((turn, index) => {
    const mine = turn.role === 'user';
    const grouped = turns[index - 1]?.role === turn.role;
    return <div key={index} className={'flex max-w-[88%] flex-col gap-1 ' +
      (mine ? 'self-end items-end' : 'self-start items-start') + (grouped ? ' -mt-2' : '')}>
      {!grouped && <span className="px-1 text-xs text-foreground-muted">
        {translate(mine ? 'sessionImport.roleUser' : 'sessionImport.roleAgent')}
      </span>}
      <p className={'max-w-full select-text rounded-xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap text-foreground [overflow-wrap:anywhere] ' +
        (mine ? 'bg-primary/10' : 'bg-muted')}>
        {previewText(turn)}
      </p>
    </div>;
  });
}

export function SessionPreviewPane({
  session,
  source,
  describeError,
  compactHeader = false,
}: {
  session: LocalSessionRow | null;
  compactHeader?: boolean;
  /** #6264 读哪台机器上的原件(与列表同一个 source)。 */
  source: SessionImportSource;
  /** 读失败时说给人听的整句(本机 / 别的机器说法不同)。 */
  describeError: (error: unknown) => string;
}) {
  const { translate } = useSessionMessages();
  const reading = useReplica(sessionImportPreview, session ? [source.deviceId, session.filePath, session.engine] : null);
  const preview = reading.state === 'value' ? reading.value : null;
  // Also a read again (the session picked again) failing over the preview read before: the file may be gone since.
  const failure = refreshFailure(reading);

  if (!session) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-center">
        <p className="text-xs leading-relaxed text-foreground-tertiary-muted">
          {translate('sessionImport.previewEmptyTitle')}
        </p>
      </div>
    );
  }

  const omitted = preview?.turnCount == null ? 0 : preview.turnCount - preview.head.length - preview.tail.length;
  const hint = preview?.turnCount === null ? translate('sessionImport.previewPartial')
    : omitted > 0 ? translate('sessionImport.previewOmitted', { count: omitted }) : null;
  return (
    <div className={'flex h-full min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain ' + (compactHeader ? 'px-6 py-5' : 'p-3')}>
      {!compactHeader && <div className="flex flex-col gap-1">
        <span className="text-sm text-foreground">{session.title || preview?.title}</span>
        <span className="text-xs break-all text-foreground-muted" title={session.cwd ?? undefined}>
          {session.cwd ?? translate('sessionImport.unknownDirectory')}
        </span>
        <span className="text-xs text-foreground-tertiary-muted">
          {LOCAL_SESSION_ENGINE_LABEL[session.engine]}
          {reading.state === 'value' && reading.value.turnCount != null ? ` ${translate('sessionImport.previewTurnCount', { count: reading.value.turnCount })}` : null}
          {reading.state === 'unknown' ? <> <Unknown className="w-12" /></> : null}
        </span>
      </div>}

      {reading.state === 'unknown' ? (
        <div className="flex items-center gap-2 text-xs text-foreground-muted">
          <LoadingIndicator size="inline" />
          {translate('sessionImport.previewLoading')}
        </div>
      ) : null}

      {failure ? (
        // 文件可能已被删/移走（清单来自索引缓存）——直说，别给一个空白的预览。
        <p className="text-xs leading-relaxed text-foreground-destructive">
          {/* 已是整句(describeImportFailure):本机的诊断原样穿过外壳,别的机器按原因说人话。 */}
          {describeError(failure)}
        </p>
      ) : null}

      {preview && <>
        <Conversation turns={preview.head} />
        {hint && <div className="flex items-center gap-3 text-xs text-foreground-muted">
          <span className="h-px flex-1 bg-border" />{hint}<span className="h-px flex-1 bg-border" />
        </div>}
        <Conversation turns={preview.tail} />
      </>}
    </div>
  );
}
