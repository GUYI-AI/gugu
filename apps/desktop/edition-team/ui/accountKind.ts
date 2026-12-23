/** Trusted Auth app_metadata is a compatibility hint (`edition.accountKind`), never a role or membership authority. */
export function hasTeamAccountMarker(user: { accountKind?: string } | null | undefined): boolean {
  return user?.accountKind !== undefined && user.accountKind !== 'personal'
}
