import { describe, expect, it, vi } from 'vitest';
import { RoutedGitExec } from './routed-git-exec';

vi.mock('@main/core/acp/sandboxed-git', () => ({ gitProgram: async (folder: string) => `for-reads:${folder}` }));
vi.mock('@main/core/utils/exec', () => ({ getGitExecutable: () => 'as-the-person' }));
vi.mock('@main/utils/shellEnv', () => ({ detectSshAuthSock: () => undefined }));
vi.mock('@main/utils/userEnv', () => ({ loginShellEnv: () => ({}) }));

const exec = new RoutedGitExec('/repo');
const program = (line: string) => exec.program(line.split(' '));

describe('which git a command runs', () => {
  it.each([
    'add -A', 'add -- a.txt', 'reset HEAD -- a.txt', 'reset --hard HEAD', 'checkout -- a.txt', 'checkout HEAD -- a.txt',
    'clean -fd', 'commit -m message', 'push', 'push --set-upstream origin HEAD', 'pull', 'fetch', 'fetch origin --force -- a:b',
    'init', 'clone url /to', 'switch --no-overwrite-ignore -c topic', 'merge --ff-only @{upstream}', '-C /other merge --abort',
    'branch -d topic', 'branch -D topic', 'branch --unset-upstream topic', 'branch --set-upstream-to=origin/topic -- topic',
    'remote add fork url', 'remote set-url fork url',
  ])('the person does: %s', async (line) => {
    await expect(program(line)).resolves.toBe('as-the-person');
  });

  it.each([
    'status --porcelain', '--no-optional-locks status --porcelain=v2', 'diff --numstat -z', 'diff-tree -r HEAD', 'log -1',
    'show :a.txt', 'cat-file --batch', 'cat-file --filters :a.png', '--literal-pathspecs ls-files --stage', 'ls-tree HEAD',
    'merge-tree --write-tree a b', 'merge-base --is-ancestor a b', 'remote', 'remote -v', 'remote show origin',
    'branch --show-current', 'rev-parse --show-toplevel', 'rev-list --count HEAD', 'symbolic-ref --short HEAD',
    'worktree list --porcelain', 'config --get core.ignorecase', 'some-command-nobody-listed',
  ])('a read: %s', async (line) => {
    await expect(program(line)).resolves.toBe('for-reads:/repo');
  });

  it('a read sent elsewhere with -C is placed by that folder, after whatever else git is told first', async () => {
    await expect(program('-C /other rev-parse HEAD')).resolves.toBe('for-reads:/other');
    await expect(program('-c core.quotepath=off -C /other -C sub ls-files')).resolves.toBe('for-reads:/other/sub');
    await expect(exec.withCwd('/elsewhere').program(['status'])).resolves.toBe('for-reads:/elsewhere');
  });

  it('a step the caller says is the person\'s runs as theirs', async () => {
    await expect(exec.program(['merge-tree', '--write-tree', 'a', 'b'], { person: true })).resolves.toBe('as-the-person');
  });
});
