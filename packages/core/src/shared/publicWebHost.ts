const PRIVATE_SUFFIXES = ['.alt', '.corp', '.example', '.home', '.internal', '.intranet', '.invalid', '.lan', '.local', '.localdomain', '.localhost', '.onion', '.private', '.test', '.home.arpa', '.ts.net'];

/**
 * A host a reader's device may ask on a stranger's behalf (a site icon, a picture in a message): a public name. An IP
 * literal, `localhost`, a single label or a private suffix is not one: a message must not make a reader's device probe
 * their own network. A public name that resolves to a private address is not caught here.
 */
export function isPublicHostName(host: string): boolean {
  const name = host.toLowerCase().replace(/\.+$/, '');
  if (!name.includes('.') || /^[\d.]+$/.test(name) || name.includes(':') || name.startsWith('[')) return false;
  return !PRIVATE_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/** An http(s) URL on a public host (`isPublicHostName`), or null. */
export function publicWebUrl(href: string): URL | null {
  try {
    const url = new URL(href);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password && isPublicHostName(url.hostname) ? url : null;
  } catch {
    return null;
  }
}
