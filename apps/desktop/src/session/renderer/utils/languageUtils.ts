import { fileLanguageIds } from './file-language-ids';

const langMap: Readonly<Record<string, string>> = {
  ...fileLanguageIds,
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  fish: 'bash',
  sass: 'sass',
};

/**
 * Utilities for detecting programming languages from file paths.
 */

/**
 * Detect programming language from file path extension.
 * Returns a Prism-style language identifier.
 */
export function getLanguageFromPath(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  return langMap[ext] || 'text';
}
