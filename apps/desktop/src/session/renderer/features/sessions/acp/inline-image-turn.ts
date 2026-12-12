import { inlineImageParts } from '@gugu/session-ui/react/components';
import { groupFileLink } from '@gugu/core/shared/ui/guguLink';
import { withFileLinkLines, type LinkedFolderFile } from '@gugu/core/shared/ui/fileLinkLines';

/**
 * The words as the agent and the transcript get them, every attached file named by its folder file's link: each picture
 * placed in them at its place, `![Image N](gugu-file://<id>)`, N counted in document order as the composer's chip shows
 * it; every other chip a line after the words (`fileLinkLines`), in the chips' order. The transcript draws them all
 * above the words, as a chat draws a message's files; the agent fetches each with download_file. A picture the composer
 * no longer holds leaves no trace.
 */
export function composerTurnText(text: string, chipIds: readonly string[], fileOf: (chipId: string) => LinkedFolderFile | undefined, label: string): string {
  let n = 0;
  const inline = new Set<string>();
  const words = inlineImageParts(text).map((part) => {
    if ('text' in part) return part.text;
    inline.add(part.imageId);
    const file = fileOf(part.imageId);
    return file ? `![${label} ${++n}](${groupFileLink(file.itemId)})` : '';
  }).join('');
  return withFileLinkLines(words, chipIds.filter(id => !inline.has(id)).flatMap(id => fileOf(id) ?? []));
}
