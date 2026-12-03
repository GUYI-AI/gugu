import { fileLanguageIds } from './file-language-ids';

const langMap: Readonly<Record<string, string>> = {
  ...fileLanguageIds,
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  fish: 'shell',
  jsonc: 'jsonc',
  svg: 'xml',
  sass: 'scss',
  toml: 'toml',
  ini: 'ini',
  properties: 'properties',
  log: 'plaintext',
  txt: 'plaintext',
};

/**
 * Map file extensions to editor language IDs (the keys of lib/codemirror/languages.ts).
 * They differ from Prism's in some cases
 */
export function getEditorLanguageId(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  // Check for special file names
  if (filePath.toLowerCase().includes('dockerfile')) return 'dockerfile';
  if (filePath.toLowerCase().includes('makefile')) return 'makefile';

  return langMap[ext] || 'plaintext';
}
