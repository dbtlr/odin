// The longest is well inside what a login may send (server/login.ts), even escaped.
const minLength = 16;
const maxLength = 256;

/**
 * The password of the owner's login (docs/configuration.md, "The owner's
 * login"), or undefined for a server that has none. Throws, and names the
 * variable, for a password of the wrong length or a missing one that a public origin needs.
 */
export function ownerPassword(env: NodeJS.ProcessEnv): string | undefined {
  const password = env['ODIN_OWNER_PASSWORD'];
  if (password === undefined && env['ODIN_ORIGIN'] === undefined) {
    return undefined;
  }
  const length = Array.from(password ?? '').length;
  if (password === undefined || length < minLength || length > maxLength) {
    throw new Error(
      `Set ODIN_OWNER_PASSWORD to a long, random password of ${minLength} to ${maxLength} characters${password === undefined ? ', because ODIN_ORIGIN is set' : ''}.`,
    );
  }
  return password;
}
