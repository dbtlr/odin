import { hasUnseen } from '../visible-text.ts';

// A Caller's name (docs/configuration.md, "Pair a Caller"). The Settings page
// imports this module, so it takes nothing from Effect or Node.

/** What is wrong with a proposed name for a Caller, as a sentence, or undefined when it can be used. */
export function callerNameProblem(name: string): string | undefined {
  const { length } = Array.from(name);
  if (length === 0) {
    return 'Give the Caller a name.';
  }
  if (length > 80) {
    return `The name has ${length} characters. Shorten it to 80 or fewer.`;
  }
  return hasUnseen(name, 'name')
    ? 'Use one line with no invisible characters and no space at either end.'
    : undefined;
}
