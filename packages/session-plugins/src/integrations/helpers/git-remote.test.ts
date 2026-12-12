import { expect, it } from 'vitest';
import { parseGitRemoteUrl } from './git-remote';

it.each([
  'HTTPS://GITHUB.COM/owner/project.git',
  'SSH://git@github.com/owner/project.git',
  'https://github.com/owner/project.git/',
  'git@github.com:owner/project.git',
])('resolves %s to the same repository slug', (url) => {
  expect(parseGitRemoteUrl(url)).toEqual({ host: 'github.com', slug: 'owner/project' });
});

it('preserves nested namespaces and strips only the final Git suffix', () => {
  expect(parseGitRemoteUrl('https://gitlab.example.com/team.git/group/project.git/')).toEqual({
    host: 'gitlab.example.com',
    slug: 'team.git/group/project',
  });
});
