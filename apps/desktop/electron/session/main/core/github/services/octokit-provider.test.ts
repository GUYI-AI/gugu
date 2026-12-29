import { err, ok } from '@gugu/session-shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { githubApiAuthService } from './github-api-auth-service-instance';
import { getOctokit } from './octokit-provider';

const mockOctokit = vi.hoisted(() => vi.fn());

vi.mock('@octokit/rest', () => ({
  Octokit: mockOctokit,
}));

vi.mock('./github-api-auth-service-instance', () => ({
  githubApiAuthService: {
    getToken: vi.fn(),
  },
}));

const mockGetToken = vi.mocked(githubApiAuthService.getToken);

describe('getOctokit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockOctokit.mockImplementation(function (options) {
      return { options };
    });
  });

  it('uses api.github.com for github.com', async () => {
    mockGetToken.mockResolvedValue(ok('github-token'));

    await expect(getOctokit('github.com')).resolves.toMatchObject({ success: true });
    expect(mockOctokit).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: 'github-token',
        baseUrl: 'https://api.github.com',
        log: expect.objectContaining({ error: expect.any(Function) }),
      })
    );
  });

  it('passes the selected account context to token resolution', async () => {
    mockGetToken.mockResolvedValue(ok('selected-account-token'));

    await expect(getOctokit('github.com', { accountId: 'github.com:42' })).resolves.toMatchObject({
      success: true,
    });

    expect(mockGetToken).toHaveBeenCalledWith('github.com', { accountId: 'github.com:42' });
    expect(mockOctokit).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: 'selected-account-token',
      })
    );
  });

  it('reads the token for each piece of work, so a client never goes on with one that was replaced or removed', async () => {
    mockGetToken.mockResolvedValueOnce(ok('token-a')).mockResolvedValueOnce(ok('token-b'))
      .mockResolvedValueOnce(err({ type: 'auth_required', host: 'github.com', message: 'auth required' }));

    await getOctokit('github.com');
    await getOctokit('github.com');

    expect(mockOctokit.mock.calls.map(([options]) => (options as { auth: string }).auth)).toEqual(['token-a', 'token-b']);
    await expect(getOctokit('github.com')).resolves.toMatchObject({ success: false });
  });

  it('uses the enterprise API base URL for GHES hosts', async () => {
    mockGetToken.mockResolvedValue(ok('ghes-token'));

    await expect(getOctokit('ghe.example.com')).resolves.toMatchObject({ success: true });
    expect(mockOctokit).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: 'ghes-token',
        baseUrl: 'https://ghe.example.com/api/v3',
        log: expect.objectContaining({ error: expect.any(Function) }),
      })
    );
  });

  it('forwards typed auth errors', async () => {
    mockGetToken.mockResolvedValue(
      err({ type: 'auth_required', host: 'ghe.example.com', message: 'auth required' })
    );

    await expect(getOctokit('ghe.example.com')).resolves.toEqual({
      success: false,
      error: { type: 'auth_required', host: 'ghe.example.com', message: 'auth required' },
    });
  });
});
