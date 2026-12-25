/**
 * The address to open after the login: `next` when it is an address of this
 * site other than the login's own, or else the chat page.
 */
export function nextPath(next: unknown): string {
  const site = 'http://odin.invalid';
  const url = typeof next === 'string' && next.startsWith('/') ? URL.parse(next, site) : null;
  // A path of two slashes would name another host once it stands alone.
  return url === null ||
    url.origin !== site ||
    url.pathname.startsWith('//') ||
    url.pathname === '/login'
    ? '/chat'
    : url.pathname + url.search + url.hash;
}
