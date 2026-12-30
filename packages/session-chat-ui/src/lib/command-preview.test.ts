import { expect, it } from 'vitest';
import { commandPreview } from './command-preview';

it.each([
  ["/bin/zsh -lc 'cd ../project; git status'", 'git status'],
  ['bash -c "cd ./app && pnpm test"', 'pnpm test'],
  [`sh -c 'echo '"'"'ok'"'"''`, "echo 'ok'"],
  ['cd "my dir"; export PATH=$HOME/$(cat .node-version)/bin:$PATH; adb devices', 'adb devices'],
  ["/bin/zsh -lc 'cd ../app; adb shell '\"'echo ok'\"", "adb shell 'echo ok'"],
  ['/bin/zsh -lc "cd ../app; adb shell \'pwd\'; echo \\""\'$HOME"\'', 'adb shell \'pwd\'; echo "$HOME"'],
  ['cd /repo', 'cd /repo'],
  ['cd /repo || exit', 'cd /repo || exit'],
  ["sh -c 'echo hello' && echo 'world'", "sh -c 'echo hello' && echo 'world'"],
  ["echo 'cd /repo; pwd'", "echo 'cd /repo; pwd'"],
])('previews %s', (input, expected) => expect(commandPreview(input)).toBe(expected));
