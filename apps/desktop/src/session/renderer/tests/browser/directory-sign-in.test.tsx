import { act } from 'react';
import '@/styles/tokens.css';
import '@renderer/index.css';
import { expect, it, vi } from 'vitest';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { Dialog, DialogContent } from '@renderer/lib/ui/dialog';
import { DirectorySignInModal } from '@renderer/features/apps/panel/directory-sign-in-modal';

const fixture = vi.hoisted(() => ({ signIn: vi.fn(), cancelSignIn: vi.fn() }));
vi.mock('@renderer/features/mcp/components/use-mcp-library', () => ({ useMcpLibrary: () => fixture }));

it('starts a sign-in only from its button, and gives it up when closed', async () => {
  const harness = createReactHarness();
  // Still waiting on the authorization page.
  fixture.signIn.mockReturnValue(new Promise(() => {}));
  const server = { name: 'docs', transport: 'http' as const, url: 'https://example.invalid/mcp', auth: 'oauth' as const, enabledByDefault: true };
  await harness.render(<SessionLocalizationProvider><Dialog open><DialogContent>
    <DirectorySignInModal name="Docs" server={server} onClose={vi.fn()} onSuccess={vi.fn()} />
  </DialogContent></Dialog></SessionLocalizationProvider>);
  try {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(fixture.signIn).not.toHaveBeenCalled();
    const button = document.querySelector<HTMLButtonElement>('[data-testid="directory-sign-in"]')!;
    await act(async () => { button.click(); });
    expect(fixture.signIn).toHaveBeenCalledExactlyOnceWith(server);
    expect(fixture.cancelSignIn).not.toHaveBeenCalled();
  } finally {
    harness.cleanup();
  }
  expect(fixture.cancelSignIn).toHaveBeenCalledExactlyOnceWith('docs');
});
