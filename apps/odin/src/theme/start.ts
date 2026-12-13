import { palettes, storageKey, themeNames, themeRuntime } from './palette.ts';

export const startTheme = `{const runtime=(${themeRuntime.toString()})(${JSON.stringify(palettes)},${JSON.stringify(storageKey)});runtime.apply(runtime.read())}`;

export const themeStyles = themeNames
  .map((name) => {
    const { mode, ...tokens } = palettes[name];
    const css = Object.entries(tokens)
      .map(([role, value]) => `--${role}:${value}`)
      .join(';');
    return `${name === 'Fjord' ? ':root,' : ''}[data-theme="${name}"]{color-scheme:${mode.toLowerCase()};--focus:${tokens.highlight};${css}}`;
  })
  .join('\n');
