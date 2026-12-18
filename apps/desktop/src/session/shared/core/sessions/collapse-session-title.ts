export function collapseSessionTitle(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
