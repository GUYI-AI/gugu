function stripGitSuffix(value: string): string {
  return value.endsWith('.git') ? value.slice(0, -4) : value;
}

export function normalizeGitRemoteSlug(slug: string): string | null {
  const value = stripGitSuffix(slug.trim()).replace(/^\/+/, '').replace(/\/+$/, '');
  if (!value || value.includes('\\')) return null;
  const parts = value.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  return parts.join('/');
}
