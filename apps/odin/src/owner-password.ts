const minLength = 16;

/**
 * The password of the owner's login (docs/configuration.md, "The owner's
 * login"), or undefined for a server that has none. Throws, and names the
 * variable, for a password that is too short or that a public origin needs.
 */
export function ownerPassword(env: NodeJS.ProcessEnv): string | undefined {
  const password = env['ODIN_OWNER_PASSWORD'];
  if (password === undefined && env['ODIN_ORIGIN'] === undefined) {
    return undefined;
  }
  if (password === undefined || Array.from(password).length < minLength) {
    throw new Error(
      `Set ODIN_OWNER_PASSWORD to a long, random password of at least ${minLength} characters${password === undefined ? ', because ODIN_ORIGIN is set' : ''}.`,
    );
  }
  return password;
}
