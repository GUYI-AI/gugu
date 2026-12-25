import { observer } from 'mobx-react-lite';
import { useLayoutEffect, useRef, useState } from 'react';
import { useSessionMessages, type SessionTranslate } from '@renderer/localization/use-session-messages';
import { useTheme } from '@renderer/lib/hooks/useTheme';
import { ModelStatusOverlay } from '@renderer/lib/text-model/model-status-overlay';
import { modelRegistry } from '@renderer/lib/text-model/model-registry';
import { useModelStatus } from '@renderer/lib/text-model/use-model';
import { log } from '@renderer/utils/logger';
import type { CodePhrases } from './code-editor';
import { createDiffController } from './diff-controller';
import { loadLanguage } from './languages';

export const codePhrases = (translate: SessionTranslate): CodePhrases => ({
  '$ unchanged lines': translate('code.unchangedLines', { count: '$' }),
  Find: translate('code.find'), Replace: translate('code.replaceWith'),
  next: translate('code.next'), previous: translate('code.previous'), all: translate('code.selectAll'),
  'match case': translate('code.matchCase'), regexp: translate('code.regexp'), 'by word': translate('code.wholeWord'),
  replace: translate('code.replace'), 'replace all': translate('code.replaceAll'), close: translate('code.close'),
  'Go to line': translate('code.goToLine'), go: translate('code.go'),
});

export const CodeMirrorDiffEditor = observer(function CodeMirrorDiffEditor({ originalUri, modifiedUri, diffStyle }: {
  originalUri: string;
  modifiedUri: string;
  diffStyle: 'split' | 'unified';
}) {
  const mount = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const { effectiveTheme } = useTheme();
  const { translate } = useSessionMessages();
  const originalStatus = useModelStatus(originalUri);
  const modifiedStatus = useModelStatus(modifiedUri);
  const status = failed ? 'error' : originalStatus !== 'ready' ? originalStatus : modifiedStatus !== 'ready' ? modifiedStatus : loaded ? 'ready' : 'loading';

  const controller = useRef<ReturnType<typeof createDiffController> | null>(null);
  const dark = useRef(effectiveTheme !== 'emlight');
  useLayoutEffect(() => {
    // A pending language load must also pick up the most recent theme.
    dark.current = effectiveTheme !== 'emlight';
    controller.current?.setDark(dark.current);
  }, [effectiveTheme]);

  useLayoutEffect(() => {
    let disposed = false;
    setFailed(false);
    setLoaded(false);
    if (originalStatus !== 'ready' || modifiedStatus !== 'ready') return;
    const original = modelRegistry.getModelByUri(originalUri);
    const modified = modelRegistry.getModelByUri(modifiedUri);
    if (!original || !modified) throw new Error('Ready diff models are missing');
    void loadLanguage(modified.languageId).then((language) => {
      if (disposed || !mount.current) return;
      controller.current = createDiffController({
        parent: mount.current, original, modified, style: diffStyle, language,
        dark: dark.current, phrases: codePhrases(translate), saved: modelRegistry.restoreDiffViewState(originalUri, modifiedUri),
        save: () => { void modelRegistry.saveFileToDisk(modifiedUri); },
      });
      setLoaded(true);
    }).catch((error: unknown) => {
      if (disposed) return;
      log.error('Failed to load diff editor', error);
      setFailed(true);
    });
    return () => {
      disposed = true;
      if (controller.current) {
        modelRegistry.saveDiffViewState(originalUri, modifiedUri, controller.current.snapshot());
        controller.current.destroy();
        controller.current = null;
      }
      mount.current?.replaceChildren();
    };
    // The editor takes its words once: another language builds it again.
  }, [originalUri, modifiedUri, diffStyle, originalStatus, modifiedStatus, translate]);

  return <div className="cm-diff relative h-full">
    <div ref={mount} className="h-full" />
    {status !== 'ready' ? <ModelStatusOverlay status={status} /> : null}
  </div>;
});
