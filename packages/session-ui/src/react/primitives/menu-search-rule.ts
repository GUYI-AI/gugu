/**
 * @@@menu-long-list - When a menu shows a search field over its rows (designer 2, 12-06). Ten 36px rows and the surface's
 * 4px padding are 368px and show without scrolling, so ten choices or fewer need no search; from the 11th the rows scroll
 * and the field goes over them. A search that also finds what the rows do not show (the provider of a model) is the only
 * way to that, so such a menu has the field at any length: the menu says so with `matchesHidden`, never by its name here.
 */
const MENU_SEARCH_FROM = 11;

export function menuShowsSearch(choices: number, { matchesHidden = false }: { matchesHidden?: boolean } = {}): boolean {
  return matchesHidden || choices >= MENU_SEARCH_FROM;
}
