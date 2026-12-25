// The longest is well inside what a login may send (server/short-body.ts), even escaped.
const minLength = 16;
const maxLength = 256;

/**
 * The password of the owner's login (docs/configuration.md, "The owner's
 * login"), or undefined for a server that has none. Throws, and names the
 * variable, for a missing one that a public origin needs, and for one that is
 * too short, too long or has a line break, which the login page cannot send.
 */
export function ownerPassword(env: NodeJS.ProcessEnv): string | undefined {
  const password = env['ODIN_OWNER_PASSWORD'];
  if (password === undefined && env['ODIN_ORIGIN'] === undefined) {
    return undefined;
  }
  const length = Array.from(password ?? '').length;
  if (
    password === undefined ||
    length < minLength ||
    length > maxLength ||
    /[\r\n]/.test(password)
  ) {
    throw new Error(
      `Set ODIN_OWNER_PASSWORD to a long, random password of ${minLength} to ${maxLength} characters, with no line break${password === undefined ? ', because ODIN_ORIGIN is set' : ''}.`,
    );
  }
  return password;
}
