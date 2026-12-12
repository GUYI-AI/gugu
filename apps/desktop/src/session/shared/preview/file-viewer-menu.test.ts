import { expect, it, vi } from 'vitest';
import { hostCatalog } from '../../../../shared/host-localization';
import { fileViewerMenuItems, type FileViewerMenuRequest } from './file-viewer-menu';

const context: FileViewerMenuRequest = { action: 'snapshot', requestId: 'preview', selection: { text: 'Selected words' } };
const labels = hostCatalog('en-US').fileViewerMenu;

it('places Comment immediately after Copy and dispatches the captured selection action', () => {
  const run = vi.fn();
  const items = fileViewerMenuItems({ ...context, commentable: true }, labels, run)
    .filter(item => item.type !== 'separator');
  expect(items.map(item => item.id)).toEqual(['copy', 'comment-selection']);
  const comment = items.find(item => item.id === 'comment-selection');
  expect(comment?.icon).toBe('comment');
  comment?.click?.();
  expect(run).toHaveBeenCalledWith('comment-selection');
});

it.each([
  { ...context },
  { ...context, commentable: false },
  { ...context, commentable: true, selection: { text: '' } },
])('omits Comment without a selection or a commentable conversation', (request) => {
  expect(fileViewerMenuItems(request, labels, vi.fn())).not.toContainEqual(expect.objectContaining({ id: 'comment-selection' }));
});
